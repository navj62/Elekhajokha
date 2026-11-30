// POST /api/import/[id]/mapping: the per-shop cache, the daily AI limit and
// the manual fallback. PUT: confirm, and what a changed mapping clears.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
const ai = vi.hoisted(() => ({ mapColumns: vi.fn(), configured: true }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));
vi.mock("@/lib/import/ai/mapColumns", () => ({ mapColumns: ai.mapColumns }));
vi.mock("@/lib/import/ai/provider", () => ({
  readAiConfig: () => (ai.configured ? { baseUrl: "http://ai.test", apiKey: "k", model: "m" } : null),
}));

import { DAILY_AI_LIMIT } from "../../../lib/import/review/limits";
import { COLUMN_VALUE_ANSWERS } from "../../../lib/import/review/schemas";
import { addShop, db, resetDb } from "./fakeDb";
import { COLUMNS, HEADERS, api, csv, fullMapping, line, staged } from "./harness";

const upload = async (lines = [line()], headers = HEADERS) => String((await api.upload(csv(lines, headers))).body.importId);

beforeEach(() => {
  resetDb();
  addShop("clerk_a", "user_a");
  session.clerkUserId = "clerk_a";
  ai.configured = true;
  ai.mapColumns.mockReset();
  ai.mapColumns.mockResolvedValue({ status: "ok", mapping: fullMapping("ROW_PER_PLEDGE"), mode: "json_schema" });
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("mapping proposal", () => {
  it("no cached mapping: one AI call, stored as AI, and the call is counted", async () => {
    const id = await upload();
    const reply = await api.propose(id);
    expect(reply).toMatchObject({ status: 200, body: { source: "AI", mapping: { layout: "ROW_PER_PLEDGE" } } });
    expect(ai.mapColumns).toHaveBeenCalledTimes(1);
    expect(db.imports[0]).toMatchObject({ status: "MAPPED", mappingSource: "AI" });
    expect(db.imports[0]?.aiCalledAt).toBeInstanceOf(Date);
  });

  it("the AI gets headers and rows only through mapColumns (which masks them); asking twice never calls it twice", async () => {
    const id = await upload();
    await api.propose(id);
    const again = await api.propose(id);
    expect(again.body.source).toBe("AI");
    expect(ai.mapColumns).toHaveBeenCalledTimes(1);
  });

  it("a confirmed mapping of the same shop with the same header row is reused: no AI call, not counted", async () => {
    await staged([line()]);
    ai.mapColumns.mockClear();

    // Same headers in another case and spacing: the same signature.
    const id = await upload([line({ Name: "Lata Kushwaha" })], HEADERS.map((header) => `  ${header.toUpperCase()} `));
    const reply = await api.propose(id);
    expect(reply.body.source).toBe("CACHE");
    expect(ai.mapColumns).not.toHaveBeenCalled();
    const stored = db.imports.find((row) => row.id === id);
    expect(stored).toMatchObject({ mappingSource: "CACHE", aiCalledAt: null });
    // The cached columns are named as this file writes its headers.
    expect((reply.body.mapping as { fields: Record<string, { column: string | null }> }).fields["customer.name"]?.column).toBe("NAME");
  });

  it("another shop's confirmed mapping is never reused", async () => {
    await staged([line()]);
    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_b";
    ai.mapColumns.mockClear();
    const reply = await api.propose(await upload());
    expect(reply.body.source).toBe("AI");
    expect(ai.mapColumns).toHaveBeenCalledTimes(1);
  });

  it("different headers are not a cache hit", async () => {
    await staged([line()]);
    ai.mapColumns.mockClear();
    const id = await upload([["Asha", "Indore"]], ["Customer", "City"]);
    expect((await api.propose(id)).body.source).toBe("AI");
  });

  it(`over ${DAILY_AI_LIMIT} AI calls today: manual mapping, status 200, never an error`, async () => {
    for (let i = 0; i < DAILY_AI_LIMIT; i++) {
      const reply = await api.propose(await upload([["Asha", `Town ${i}`]], ["Customer", `City ${i}`]));
      expect(reply.body.source).toBe("AI");
    }
    ai.mapColumns.mockClear();

    const id = await upload([["Asha", "Indore"]], ["Customer", "Village"]);
    const reply = await api.propose(id);
    expect(reply).toEqual({ status: 200, body: { source: "MANUAL", mapping: null, reason: "AI_LIMIT" } });
    expect(ai.mapColumns).not.toHaveBeenCalled();
    expect(db.imports.find((row) => row.id === id)).toMatchObject({ status: "MAPPED", mappingSource: "MANUAL", aiCalledAt: null });

    // The owner can still map by hand and continue.
    const confirmed = await api.confirm(id, "CUSTOMERS_ONLY", { "customer.name": "Customer", "customer.region": "Village" });
    expect(confirmed.status).toBe(200);
  });

  it("a cache hit over the AI limit still works", async () => {
    await staged([line()]);
    for (const row of db.imports) row.aiCalledAt = new Date();
    for (let i = 0; i < DAILY_AI_LIMIT; i++) db.imports.push({ ...structuredClone(db.imports[0]), id: `old-${i}`, headerSignature: `sig-${i}` });
    expect((await api.propose(await upload())).body.source).toBe("CACHE");
  });

  it("provider failure or no AI configured: manual mapping", async () => {
    ai.mapColumns.mockResolvedValue({ status: "manual", reason: "RATE_LIMITED" });
    expect((await api.propose(await upload())).body).toEqual({ source: "MANUAL", mapping: null, reason: "RATE_LIMITED" });

    ai.configured = false;
    ai.mapColumns.mockClear();
    const reply = await api.propose(await upload([["Asha", "Indore"]], ["Customer", "City"]));
    expect(reply.body).toEqual({ source: "MANUAL", mapping: null, reason: "NOT_CONFIGURED" });
    expect(ai.mapColumns).not.toHaveBeenCalled();
  });
});

describe("mapping proposal asked again while the AI is still answering (Phase 5)", () => {
  it("a second call during the first one's AI call: 409 MAPPING_IN_PROGRESS, nothing stored, the first one's mapping wins", async () => {
    const id = await upload();
    let answer: (value: unknown) => void = () => {};
    ai.mapColumns.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

    const first = api.propose(id);
    await vi.waitFor(() => expect(ai.mapColumns).toHaveBeenCalledTimes(1));
    const reservedAt = db.imports[0]?.aiCalledAt;

    const second = await api.propose(id);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "MAPPING_IN_PROGRESS" });
    expect(db.imports[0]).toMatchObject({ mappingSource: null, aiCalledAt: reservedAt });

    answer({ status: "ok", mapping: fullMapping("ROW_PER_PLEDGE"), mode: "json_schema" });
    expect((await first).body).toMatchObject({ source: "AI" });
    expect(ai.mapColumns).toHaveBeenCalledTimes(1);
    expect(db.imports[0]).toMatchObject({ status: "MAPPED", mappingSource: "AI" });

    // Once stored, asking again returns it.
    expect((await api.propose(id)).body).toMatchObject({ source: "AI" });
  });

  it("a reservation younger than 90 s with no proposal is in progress", async () => {
    const id = await upload();
    const row = db.imports.find((r) => r.id === id);
    if (!row) throw new Error("no import");
    row.aiCalledAt = new Date(Date.now() - 80_000);
    expect((await api.propose(id)).body).toMatchObject({ code: "MAPPING_IN_PROGRESS" });
    expect(ai.mapColumns).not.toHaveBeenCalled();
  });

  it("a reservation older than 90 s with no proposal (the request died): manual TIMEOUT, never a second AI call", async () => {
    const id = await upload();
    const row = db.imports.find((r) => r.id === id);
    if (!row) throw new Error("no import");
    const reservedAt = new Date(Date.now() - 91_000);
    row.aiCalledAt = reservedAt;

    expect(await api.propose(id)).toEqual({ status: 200, body: { source: "MANUAL", mapping: null, reason: "TIMEOUT" } });
    expect(ai.mapColumns).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: "MAPPED", mappingSource: "MANUAL", aiCalledAt: reservedAt });
  });
});

describe("mapping confirm", () => {
  it("a column that is not a header, or no name column, is a 400", async () => {
    const id = await upload();
    expect(await api.confirm(id, "ROW_PER_PLEDGE", { ...COLUMNS, "customer.mobile": "Phone" })).toMatchObject({
      status: 400,
      body: { code: "UNKNOWN_COLUMN" },
    });
    expect(await api.confirm(id, "ROW_PER_PLEDGE", { ...COLUMNS, "customer.name": null })).toMatchObject({
      status: 400,
      body: { code: "NAME_REQUIRED" },
    });
    expect(db.imports[0]?.status).toBe("UPLOADED");
  });

  it("confirming stages the import", async () => {
    const id = await upload([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]);
    const reply = await api.confirm(id, "ROW_PER_PLEDGE");
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ status: "IN_REVIEW", counts: { customers: 2, pledges: 2, items: 2 }, blockers: { blocked: false } });
    expect(db.imports[0]).toMatchObject({ status: "IN_REVIEW", mappingSource: "MANUAL" });
    expect(db.imports[0]?.mappingConfirmedAt).toBeInstanceOf(Date);
    expect(db.importRows.map((row) => row.kind).sort()).toEqual(["CUSTOMER", "CUSTOMER", "ITEM", "ITEM", "PLEDGE", "PLEDGE"]);
  });

  it("a changed mapping keeps row edits and clears every file-wide answer about a column's values", async () => {
    // Small rates (rate unit is asked) and dates that read both ways (date order is asked).
    const lines = [line({ Rate: "2", Date: "03/04/2026" }), line({ No: "A-102", Name: "Lata Kushwaha", Rate: "1.5", Date: "05/06/2026" })];
    const id = await staged(lines);
    const ids = (reply: { body: Record<string, unknown> }) => (reply.body.openQuestions as { id: string }[]).map((q) => q.id);

    const answered = await api.answers(id, { rateUnit: "MONTHLY", dateOrder: { pledgeDate: "DMY" }, interestRate: "24" });
    expect(ids(answered)).toEqual([]);
    await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Ramesh Patel" });

    // The same mapping again: nothing is cleared.
    expect(ids(await api.confirm(id, "ROW_PER_PLEDGE"))).toEqual([]);

    // One column changes.
    const changed = await api.confirm(id, "ROW_PER_PLEDGE", { ...COLUMNS, "customer.address": null });
    expect(changed.status).toBe(200);
    expect(ids(changed).sort()).toEqual(["ADDRESS", "DATE_ORDER:pledgeDate", "RATE_UNIT"]);

    const answers = db.imports[0]?.fileAnswers as Record<string, unknown>;
    for (const name of COLUMN_VALUE_ANSWERS) expect(answers).not.toHaveProperty(name);
    // An answer that stands in for a missing column is kept.
    expect(answers).toMatchObject({ interestRate: "24" });

    // The row edit is still stored and still applied.
    expect(db.importRowChanges).toMatchObject([{ kind: "EDIT", rowNumber: 2, field: "customer.name", value: "Ramesh Patel" }]);
    const customer = db.importRows.find((row) => row.kind === "CUSTOMER" && row.rowNumber === 2);
    expect((customer?.data as { values: { name: string } }).values.name).toBe("Ramesh Patel");
  });
});
