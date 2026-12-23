// Pure flow helpers of the import screens: which step to show, the mapping
// screen's load decision and change warning, rows found by reference after a
// re-stage, one change at a time, the commit loop, the nav-feature cache.

import { describe, expect, it, vi } from "vitest";
import { FIELD_KEYS } from "../../../lib/import/ai/fields";
import type { ColumnMapping } from "../../../lib/import/ai/mappingSchema";
import type { ApiFailure, ApiResult } from "../../../lib/import/ui/api";
import { RETRY_DELAYS_MS, progressPercent, runCommitLoop } from "../../../lib/import/ui/commitLoop";
import { createFeatureCache, fetchImportEnabled } from "../../../lib/import/ui/featureCache";
import {
  MAPPING_POLL_MAX_MS,
  answersLostByMappingChange,
  mappingAction,
  mappingChanged,
  waitStep,
} from "../../../lib/import/ui/mappingFlow";
import { MutationGate, UNSETTLED_WINDOW_MS } from "../../../lib/import/ui/mutationGate";
import { clampPage, editableFields, fieldKeyOf, reresolve, rowFlags, rowTitle } from "../../../lib/import/ui/rowState";
import { IMPORT_STATUS_LABELS, listAction } from "../../../lib/import/ui/statusLabels";
import { summaryOf } from "../../../lib/import/ui/stageSummary";
import type { StageResponse } from "../../../lib/import/ui/types";
import { allowedSteps, canOpen, resolveStep } from "../../../lib/import/ui/steps";
import type { ChunkReply, ImportStatus, StageSummary, StagedRow } from "../../../lib/import/ui/types";

const STATUSES: ImportStatus[] = ["UPLOADED", "MAPPED", "IN_REVIEW", "COMMITTING", "COMMITTED", "FAILED", "UNDONE", "DISCARDED"];

const summary = (openQuestions: number, over: { itemSetup?: boolean; items?: number; layout?: string } = {}): StageSummary =>
  ({
    layout: over.layout ?? "ROW_PER_PLEDGE",
    counts: { items: over.items ?? 0, unplacedItems: 0 },
    openQuestions: [
      ...Array.from({ length: openQuestions }, () => ({ kind: "REGION" })),
      ...(over.itemSetup ? [{ kind: "ITEM_SETUP" }] : []),
    ],
  }) as unknown as StageSummary;

describe("resolveStep: ?step= is checked against the status", () => {
  it("each status falls back to its own step", () => {
    expect(resolveStep("UPLOADED", null, null)).toBe("mapping");
    expect(resolveStep("MAPPED", null, "preview")).toBe("mapping");
    expect(resolveStep("IN_REVIEW", summary(2), null)).toBe("questions");
    expect(resolveStep("IN_REVIEW", summary(0), null)).toBe("preview");
    expect(resolveStep("COMMITTING", null, "preview")).toBe("commit");
    expect(resolveStep("FAILED", null, "summary")).toBe("commit");
    expect(resolveStep("COMMITTED", null, "mapping")).toBe("summary");
    expect(resolveStep("UNDONE", null, "commit")).toBe("summary");
    expect(resolveStep("DISCARDED", null, "mapping")).toBeNull();
  });

  it("a valid request is honoured; anything else is ignored", () => {
    expect(resolveStep("IN_REVIEW", summary(2), "preview")).toBe("preview");
    expect(resolveStep("IN_REVIEW", summary(0), "mapping")).toBe("mapping");
    expect(resolveStep("IN_REVIEW", summary(2), "<script>")).toBe("questions");
    expect(resolveStep("IN_REVIEW", summary(2), "commit")).toBe("questions");
  });

  it("every status has a label; only shown statuses have an action", () => {
    for (const status of STATUSES) expect(IMPORT_STATUS_LABELS[status].label).not.toBe("");
    expect(listAction("DISCARDED")).toBeNull();
    for (const status of STATUSES.filter((s) => s !== "DISCARDED")) {
      expect(listAction(status)).not.toBeNull();
      expect(allowedSteps(status).length).toBeGreaterThan(0);
    }
  });
});

describe("the Item types step (owner decisions A5, A11)", () => {
  it("sits between Questions and Preview, and only when the file has items", () => {
    expect(allowedSteps("IN_REVIEW", summary(0, { items: 3 }))).toEqual(["mapping", "questions", "itemTypes", "preview"]);
    expect(allowedSteps("IN_REVIEW", summary(0, { items: 0 }))).toEqual(["mapping", "questions", "preview"]);
    expect(allowedSteps("IN_REVIEW", summary(0, { items: 3, layout: "CUSTOMERS_ONLY" }))).toEqual(["mapping", "questions", "preview"]);
  });

  it("opens by default after the questions, before the preview", () => {
    expect(resolveStep("IN_REVIEW", summary(1, { items: 3, itemSetup: true }), null)).toBe("questions");
    expect(resolveStep("IN_REVIEW", summary(0, { items: 3, itemSetup: true }), null)).toBe("itemTypes");
    expect(resolveStep("IN_REVIEW", summary(0, { items: 3 }), null)).toBe("preview");
  });

  it("the preview is locked while the item types are open, except for an owner already in it", () => {
    const open = summary(0, { items: 3, itemSetup: true });
    expect(canOpen("preview", "IN_REVIEW", open)).toBe(false);
    expect(resolveStep("IN_REVIEW", open, "preview")).toBe("itemTypes");
    expect(resolveStep("IN_REVIEW", open, "preview", true)).toBe("preview");
    // Questions and Columns stay open.
    expect(resolveStep("IN_REVIEW", open, "questions")).toBe("questions");
    expect(resolveStep("IN_REVIEW", summary(0, { items: 3 }), "preview")).toBe("preview");
  });
});

describe("mapping screen", () => {
  it("never asks for a proposal when one is stored", () => {
    expect(mappingAction({ status: "UPLOADED", mappingSource: null })).toBe("PROPOSE");
    expect(mappingAction({ status: "MAPPED", mappingSource: "AI" })).toBe("USE_STORED");
    expect(mappingAction({ status: "MAPPED", mappingSource: "MANUAL" })).toBe("USE_STORED");
    expect(mappingAction({ status: "IN_REVIEW", mappingSource: "CACHE" })).toBe("USE_STORED");
    expect(mappingAction({ status: "COMMITTED", mappingSource: "AI" })).toBe("NOT_MAPPABLE");
  });

  it("while another request waits for the AI: wait, use the result once stored, ask again only after the limit", () => {
    expect(waitStep({ status: "UPLOADED", mappingSource: null }, 10_000)).toBe("WAIT");
    expect(waitStep({ status: "MAPPED", mappingSource: "AI" }, 10_000)).toBe("USE_STORED");
    expect(waitStep({ status: "UPLOADED", mappingSource: null }, MAPPING_POLL_MAX_MS)).toBe("PROPOSE");
  });

  const mapping = (columns: Partial<Record<(typeof FIELD_KEYS)[number], string>>): ColumnMapping => ({
    layout: "ROW_PER_PLEDGE",
    fields: Object.fromEntries(FIELD_KEYS.map((key) => [key, { column: columns[key] ?? null, confidence: 1 }])) as ColumnMapping["fields"],
    questions: [],
  });

  it("counts the column-value answers a changed mapping clears, per subject", () => {
    const current = mapping({ "customer.name": "Name", "pledge.interestRate": "Rate" });
    const stored = {
      rateUnit: "MONTHLY" as const,
      weightUnits: { gm: "g" as const, kgs: "kg" as const },
      dateOrder: { pledgeDate: "DMY" as const },
      region: { mode: "ONE" as const, value: "Indore" },
      samePerson: { "address:2": true },
    };
    const same = { layout: "ROW_PER_PLEDGE" as const, fields: { "customer.name": "Name", "pledge.interestRate": "Rate" } };
    const changed = { layout: "ROW_PER_PLEDGE" as const, fields: { "customer.name": "Name", "pledge.interestRate": "Rate %" } };

    expect(mappingChanged(current, same)).toBe(false);
    expect(answersLostByMappingChange(stored, current, true, same)).toBe(0);
    // rateUnit 1 + weightUnits 2 + dateOrder 1; region and samePerson are kept.
    expect(answersLostByMappingChange(stored, current, true, changed)).toBe(4);
    // Never confirmed: nothing to lose.
    expect(answersLostByMappingChange(stored, current, false, changed)).toBe(0);
    expect(mappingChanged(current, { ...same, layout: "ROW_PER_ITEM" })).toBe(true);
  });
});

const row = (ref: string, over: Partial<StagedRow> = {}): StagedRow => ({
  rowNumber: Number(ref.split(":")[1]),
  kind: ref.startsWith("customer") ? "CUSTOMER" : ref.startsWith("pledge") ? "PLEDGE" : "ITEM",
  customerRef: null,
  pledgeRef: null,
  data: { rowRef: ref, rowNumbers: [Number(ref.split(":")[1])], values: {} },
  raw: {},
  issues: [],
  problemCount: 0,
  ...over,
});

describe("rows by reference", () => {
  it("finds a row or a pledge's item again after a re-stage; null when it is gone", () => {
    const rows = [row("pledge:2", { items: [row("item:2"), row("item:3")] }), row("pledge:5")];
    expect(reresolve("pledge:5", rows)?.rowNumber).toBe(5);
    expect(reresolve("item:3", rows)?.rowNumber).toBe(3);
    expect(reresolve("pledge:9", rows)).toBeNull();
  });

  it("clamps the page when it emptied", () => {
    expect(clampPage(3, 101, 50)).toBe(3);
    expect(clampPage(3, 100, 50)).toBe(2);
    expect(clampPage(3, 0, 50)).toBe(1);
    expect(clampPage(0, 10, 50)).toBe(1);
  });

  it("issue fields get the API's prefix by row kind", () => {
    expect(fieldKeyOf("CUSTOMER", "mobile")).toBe("customer.mobile");
    expect(fieldKeyOf("UNPLACED_ITEM", "grossWeight")).toBe("item.grossWeight");
    expect(fieldKeyOf("PLEDGE", "nonsense")).toBeNull();
    expect(editableFields("ITEM").every((key) => key.startsWith("item."))).toBe(true);
  });

  it("flags count a pledge's items too; titles fall back to the file value", () => {
    const issue = (kind: "error" | "question" | "check") => ({ rowRef: "x", field: "f", kind, message: "m" });
    const pledge = row("pledge:2", { issues: [issue("check")], items: [row("item:2", { issues: [issue("error"), issue("question")] })] });
    expect(rowFlags(pledge)).toEqual({ errors: 1, questions: 1, checks: 1 });
    expect(rowTitle(row("customer:4", { raw: { name: "Asha" } }))).toBe("Asha");
    expect(rowTitle(row("pledge:4"))).toBe("Pledge from row 4");
  });
});

describe("MutationGate", () => {
  const ok = <T,>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });

  it("one change at a time: a second tap while one runs is ignored", async () => {
    const gate = new MutationGate();
    let release: (value: ApiResult<number>) => void = () => {};
    const first = gate.run(() => new Promise<ApiResult<number>>((resolve) => (release = resolve)));
    const request = vi.fn(async () => ok(2));
    expect(gate.busy).toBe(true);
    expect(await gate.run(request)).toBe("busy");
    expect(request).not.toHaveBeenCalled();
    release(ok(1));
    expect(await first).toEqual(ok(1));
    expect(gate.busy).toBe(false);
    expect(await gate.run(request)).toEqual(ok(2));
  });

  it("a CONFLICT is ours only shortly after one of our requests lost its reply", async () => {
    let now = 1_000_000;
    const gate = new MutationGate(() => now);
    expect(gate.conflictSource()).toBe("OTHER");
    await gate.run(async () => ({ ok: false, status: 0, code: "NETWORK", message: null, body: {} }) as ApiFailure);
    now += 5_000;
    expect(gate.conflictSource()).toBe("OWN");
    now += UNSETTLED_WINDOW_MS;
    expect(gate.conflictSource()).toBe("OTHER");
  });

  it("tells subscribers when it is busy (to disable controls)", async () => {
    const gate = new MutationGate();
    const seen: boolean[] = [];
    const stop = gate.subscribe((busy) => seen.push(busy));
    await gate.run(async () => ok(1));
    stop();
    await gate.run(async () => ok(1));
    expect(seen).toEqual([true, false]);
  });
});

describe("runCommitLoop", () => {
  const progress = (done: number, total = 4) => ({ pledges: { done, total }, customers: { done, total } });
  const reply = (data: ChunkReply): ApiResult<ChunkReply> => ({ ok: true, status: 200, data });
  const failure = (status: number, code: string): ApiFailure => ({ ok: false, status, code, message: null, body: {} });

  it("calls chunks until done and reports progress", async () => {
    const chunks = [
      reply({ status: "COMMITTING", done: false, progress: progress(2) }),
      reply({ status: "COMMITTED", done: true, progress: progress(4), counts: { customersCreated: 4, customersLinked: 0, pledges: 4, items: 4, itemTypesCreated: 0, rowsExcluded: 0 } }),
    ];
    const seen: number[] = [];
    const outcome = await runCommitLoop({ chunk: async () => chunks.shift() as ApiResult<ChunkReply>, sleep: async () => {}, onProgress: (p) => seen.push(progressPercent(p)) });
    expect(outcome).toMatchObject({ kind: "done", counts: { pledges: 4 } });
    expect(seen).toEqual([50, 100]);
  });

  it("network failures and 5xx without a stored failure: the same call again, 3 times, 1 s / 2 s / 4 s apart", async () => {
    const sleeps: number[] = [];
    const answers = [failure(0, "NETWORK"), failure(503, "STAGE_TIMEOUT"), reply({ status: "COMMITTED", done: true, progress: progress(4) })];
    const chunk = vi.fn(async () => answers.shift() as ApiResult<ChunkReply>);
    const outcome = await runCommitLoop({ chunk, sleep: async (ms) => void sleeps.push(ms), onProgress: () => {} });
    expect(outcome.kind).toBe("done");
    expect(chunk).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1_000, 2_000]);
  });

  it("after 3 retries: interrupted, so the owner gets Continue import", async () => {
    const sleeps: number[] = [];
    const chunk = vi.fn(async () => failure(0, "NETWORK"));
    const outcome = await runCommitLoop({ chunk, sleep: async (ms) => void sleeps.push(ms), onProgress: () => {} });
    expect(outcome.kind).toBe("interrupted");
    expect(chunk).toHaveBeenCalledTimes(1 + RETRY_DELAYS_MS.length);
    expect(sleeps).toEqual([...RETRY_DELAYS_MS]);
  });

  it("a stored failure stops at once (no retry); NOT_COMMITTING asks for a re-read; 4xx stop", async () => {
    const sleep = vi.fn(async () => {});
    expect((await runCommitLoop({ chunk: async () => failure(500, "COMMIT_FAILED"), sleep, onProgress: () => {} })).kind).toBe("failed");
    expect((await runCommitLoop({ chunk: async () => failure(409, "NOT_COMMITTING"), sleep, onProgress: () => {} })).kind).toBe("stateChanged");
    expect((await runCommitLoop({ chunk: async () => failure(402, "SUBSCRIPTION_REQUIRED"), sleep, onProgress: () => {} })).kind).toBe("interrupted");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("stops when the page is left", async () => {
    let calls = 0;
    const outcome = await runCommitLoop({
      chunk: async () => {
        calls += 1;
        return reply({ status: "COMMITTING", done: false, progress: progress(1) });
      },
      sleep: async () => {},
      onProgress: () => {},
      shouldStop: () => calls >= 2,
    });
    expect(outcome).toEqual({ kind: "stopped" });
    expect(calls).toBe(2);
  });

  it("progressPercent", () => {
    expect(progressPercent(null)).toBe(0);
    expect(progressPercent({ pledges: { done: 0, total: 0 }, customers: { done: 0, total: 0 } })).toBe(0);
    expect(progressPercent({ pledges: { done: 1, total: 3 }, customers: { done: 0, total: 0 } })).toBe(33);
    expect(progressPercent({ pledges: { done: 9, total: 3 }, customers: { done: 0, total: 1 } })).toBe(75);
  });
});

describe("nav feature cache (per signed-in Clerk user)", () => {
  it("asks once per user; another user asks again; signed out is off without asking", async () => {
    const fetcher = vi.fn(async () => true);
    const cache = createFeatureCache(fetcher);
    expect(await cache.get("user_a")).toBe(true);
    expect(await cache.get("user_a")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await cache.get("user_b")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await cache.get(null)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("a failed check is off and not cached", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
    const cache = createFeatureCache(fetcher);
    expect(await cache.get("user_a")).toBe(false);
    expect(await cache.get("user_a")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("only 200 { enabled: true } is on; 404 is off; other statuses throw (not cached)", async () => {
    const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
    expect(await fetchImportEnabled(reply(200, { enabled: true }) as unknown as typeof fetch)).toBe(true);
    expect(await fetchImportEnabled(reply(200, { enabled: "yes" }) as unknown as typeof fetch)).toBe(false);
    expect(await fetchImportEnabled(reply(404, { code: "NOT_FOUND" }) as unknown as typeof fetch)).toBe(false);
    await expect(fetchImportEnabled(reply(500, {}) as unknown as typeof fetch)).rejects.toThrow();
  });
});

describe("the summary kept after a change", () => {
  it("keeps the shared item type list the reply carries, so the row sheet's picker is not emptied", () => {
    const reply = {
      status: "IN_REVIEW",
      revision: 4,
      layout: "ROW_PER_PLEDGE",
      openQuestions: [],
      notices: [],
      counts: {} as StageResponse["counts"],
      blockers: { blocked: false, errors: 0, checks: 0, openSteps: 0, unplacedItems: 0 },
      newItemTypes: ["Kamarbandh"],
      excludedRows: 0,
      itemTypeList: [
        { label: "Ring", source: "STANDARD" },
        { label: "Kamarbandh", source: "NEW" },
      ],
    } satisfies StageResponse;
    expect(summaryOf(reply).itemTypeList).toEqual(reply.itemTypeList);
    expect(summaryOf(reply)).not.toHaveProperty("status");
    const { itemTypeList: _list, ...withoutList } = reply;
    void _list;
    expect(summaryOf(withoutList)).not.toHaveProperty("itemTypeList");
  });
});
