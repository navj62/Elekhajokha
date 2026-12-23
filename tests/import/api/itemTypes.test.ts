// The Item types step through the API (owner decisions D1-D6, A1-A12): its
// lines only on request, the name rules, an existing type that must be in the
// shared list, the row's own type chosen from that list, imports staged
// before the step, and one shop's types never in another shop's list.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import { addShop, db, hooks, resetDb } from "./fakeDb";
import { COLUMNS, api, line, staged } from "./harness";

type Line = { key: string; decided: string | null; labels: string[]; name?: string; joins?: unknown };
type Stage = { itemTypeLines?: Line[]; itemTypeList?: { label: string; source: string }[]; openQuestions: { id: string }[] };
const stageOf = (body: Record<string, unknown>) => body.stage as Stage;
const importRow = (id: string) => db.imports.find((entry) => entry.id === id) as { revision: number; fileAnswers: unknown; staged: { stage: Stage } };
const itemValues = (rowNumber: number) =>
  (db.importRows.find((row) => row.kind === "ITEM" && row.rowNumber === rowNumber) as { data: { values: Record<string, unknown>; ownType?: true } } | undefined)?.data;

const ledger = () => [
  line({ No: "1", Item: "Kamarbandh" }),
  line({ No: "2", Item: "Hasli" }),
  line({ No: "3", Item: "Chain" }),
];

beforeEach(() => {
  resetDb();
  addShop("clerk_a", "user_a");
  session.clerkUserId = "clerk_a";
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("reading the lines", () => {
  it("only on request; the shared list always; a change's reply never carries the lines", async () => {
    const id = await staged(ledger());
    const plain = await api.read(id);
    expect(stageOf(plain.body).itemTypeLines).toBeUndefined();
    expect(stageOf(plain.body).itemTypeList?.length).toBe(10);
    const full = await api.read(id, "?itemTypes=1");
    expect(stageOf(full.body).itemTypeLines?.map((entry) => [entry.key, entry.decided])).toEqual([
      ["kamarbandh", null],
      ["hasli", null],
      ["chain", "AUTO"],
    ]);
    const changed = await api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } });
    expect(changed.status).toBe(200);
    expect(changed.body.itemTypeLines).toBeUndefined();
    expect((changed.body.itemTypeList as { label: string; source: string }[]).at(-1)).toEqual({ label: "Kamarbandh", source: "NEW" });
  });

  it("an import staged before the step existed: the lines are worked out on read, and nothing is written", async () => {
    const id = await staged(ledger());
    const row = importRow(id);
    delete row.staged.stage.itemTypeLines;
    delete row.staged.stage.itemTypeList;
    const before = structuredClone(db.imports);
    const read = await api.read(id, "?itemTypes=1");
    expect(stageOf(read.body).itemTypeLines?.map((entry) => entry.key)).toEqual(["kamarbandh", "hasli", "chain"]);
    expect(stageOf(read.body).itemTypeList?.length).toBe(10);
    expect(db.imports).toEqual(before);
  });
});

describe("an import staged before the step existed (review fix)", () => {
  it("gets fresh blockers, questions and counts with its fresh lines, nothing written; start still refuses with BLOCKED", async () => {
    const id = await staged(ledger());
    const row = importRow(id) as unknown as { staged: { stage: Record<string, unknown> } };
    const fresh = structuredClone(row.staged.stage);
    // What an old run stored: no lines, no list, and numbers from before the step.
    delete row.staged.stage.itemTypeLines;
    delete row.staged.stage.itemTypeList;
    row.staged.stage.openQuestions = [{ id: "ITEM_TYPE:old", kind: "ITEM_TYPE", field: "item.itemType", message: "old", rowCount: 9, decisions: 9 }];
    row.staged.stage.blockers = { blocked: false, errors: 0, checks: 0, openSteps: 0, unplacedItems: 0 };
    row.staged.stage.counts = { ...(fresh.counts as object), decisions: 99, steps: 99 };
    const before = structuredClone(db.imports);

    for (const query of ["?itemTypes=1", ""]) {
      const read = stageOf((await api.read(id, query)).body) as unknown as Record<string, unknown>;
      expect(read.blockers).toEqual(fresh.blockers);
      expect(read.openQuestions).toEqual(fresh.openQuestions);
      expect(read.counts).toEqual(fresh.counts);
      expect(read.itemTypeList).toEqual(fresh.itemTypeList);
      if (query !== "") expect(read.itemTypeLines).toEqual(fresh.itemTypeLines);
    }
    expect(db.imports).toEqual(before);
    expect((fresh.blockers as { blocked: boolean }).blocked).toBe(true);
    expect(await api.commit(id)).toMatchObject({ status: 409, body: { code: "BLOCKED" } });
  });
});

describe("answers on the step", () => {
  it("many lines in one request, the names stored in one spelling", async () => {
    const id = await staged(ledger());
    const reply = await api.answers(id, {
      itemTypes: { kamarbandh: { action: "CREATE", label: "  Kamar  bandh " }, hasli: { action: "MAP", label: "necklace" } },
      metalByType: { kamarbandh: "SILVER" },
    });
    expect(reply.status).toBe(200);
    expect(importRow(id).fileAnswers).toMatchObject({ itemTypes: { kamarbandh: { action: "CREATE", label: "Kamar bandh" } } });
    const lines = stageOf((await api.read(id, "?itemTypes=1")).body).itemTypeLines ?? [];
    expect(lines.map((entry) => [entry.key, entry.decided, entry.labels])).toEqual([
      ["kamarbandh", "CREATE", ["Kamar bandh"]],
      ["hasli", "MAP", ["Necklace"]],
      ["chain", "AUTO", ["Chain"]],
    ]);
  });

  it.each([
    ["empty", "   "],
    ["51 characters", "x".repeat(51)],
    ["a control character", "Nath\u0000Set"],
  ])("a name that is %s is a 400 and nothing is saved", async (_name, label) => {
    const id = await staged(ledger());
    const before = structuredClone(db.imports);
    const reply = await api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label } } });
    expect(reply).toMatchObject({ status: 400, body: { code: "VALIDATION" } });
    expect(db.imports).toEqual(before);
  });

  it("a name of exactly 50 characters is taken", async () => {
    const id = await staged(ledger());
    expect((await api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "x".repeat(50) } } })).status).toBe(200);
  });

  it("an existing type that is not in the shared list is a 400 with its message, and nothing is saved", async () => {
    const id = await staged(ledger());
    const before = structuredClone(db.imports);
    const reply = await api.answers(id, { itemTypes: { kamarbandh: { action: "MAP", label: "Deleted Type" } } });
    expect(reply).toMatchObject({ status: 400, body: { code: "UNKNOWN_ITEM_TYPE", error: "That item type is not in the list any more. Choose again." } });
    expect(db.imports).toEqual(before);
  });

  it("a new type named in the same request can be chosen as an existing type by another line", async () => {
    const id = await staged(ledger());
    const reply = await api.answers(id, {
      itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" }, hasli: { action: "MAP", label: "JHUMKA" } },
    });
    expect(reply.status).toBe(200);
  });

  it("two saves computed from the same revision: the second is a 409", async () => {
    const id = await staged(ledger());
    hooks.beforeTransaction = () => {
      const row = db.imports.find((entry) => entry.id === id);
      if (row) row.revision = (row.revision as number) + 1;
    };
    const reply = await api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } });
    expect(reply).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    expect(importRow(id).fileAnswers ?? {}).toEqual({});
  });
});

describe("the row's own type", () => {
  it("is chosen from the shared list, including this import's new types, and wins over its line", async () => {
    const id = await staged(ledger());
    await api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" }, hasli: { action: "MAP", label: "Necklace" } } });
    const reply = await api.edit(id, { rowRef: "item:3", field: "item.itemType", value: "kamarbandh" });
    expect(reply.status).toBe(200);
    expect(itemValues(3)).toMatchObject({ values: { itemType: "Kamarbandh", itemName: "Hasli" }, ownType: true });
    // Back to the step's choice.
    expect((await api.edit(id, { rowRef: "item:3", field: "item.itemType", reset: true })).status).toBe(200);
    expect(itemValues(3)).toMatchObject({ values: { itemType: "Necklace" } });
    expect(itemValues(3)?.ownType).toBeUndefined();
  });

  it("a type not in the list is a 400; a blank or an over-long one is not valid", async () => {
    const id = await staged(ledger());
    expect(await api.edit(id, { rowRef: "item:4", field: "item.itemType", value: "Payal" })).toMatchObject({ status: 400, body: { code: "UNKNOWN_ITEM_TYPE" } });
    expect(await api.edit(id, { rowRef: "item:4", field: "item.itemType", value: null })).toMatchObject({ status: 400, body: { code: "VALIDATION" } });
    expect(await api.edit(id, { rowRef: "item:4", field: "item.itemType", value: "x".repeat(51) })).toMatchObject({ status: 400, body: { code: "VALIDATION" } });
    expect(db.importRowChanges).toEqual([]);
  });
});

describe("one shop's item types never reach another shop", () => {
  it("shop B's custom type is not in shop A's list or lines, and A cannot choose it", async () => {
    addShop("clerk_b", "user_b");
    db.pledgeItemTypes.push({ id: "b-1", label: "Payal-B", isDefault: false, userId: "user_b" });
    db.pledgeItemTypes.push({ id: "a-1", label: "Kamarbandh", isDefault: false, userId: "user_a" });
    const id = await staged(ledger());
    const read = await api.read(id, "?itemTypes=1");
    const text = JSON.stringify(read.body);
    expect(text).not.toContain("Payal-B");
    expect(stageOf(read.body).itemTypeList?.map((entry) => entry.label)).toContain("Kamarbandh");
    expect(stageOf(read.body).itemTypeLines?.find((entry) => entry.key === "kamarbandh")).toMatchObject({ decided: "AUTO", labels: ["Kamarbandh"] });
    expect(await api.answers(id, { itemTypes: { hasli: { action: "MAP", label: "Payal-B" } } })).toMatchObject({ status: 400, body: { code: "UNKNOWN_ITEM_TYPE" } });
    expect(await api.edit(id, { rowRef: "item:3", field: "item.itemType", value: "Payal-B" })).toMatchObject({ status: 400 });

    // Shop B cannot read shop A's lines at all.
    session.clerkUserId = "clerk_b";
    expect(await api.read(id, "?itemTypes=1")).toMatchObject({ status: 404 });
    // And shop B's own import lists its type, never shop A's.
    const own = await staged(ledger());
    const labels = stageOf((await api.read(own, "?itemTypes=1")).body).itemTypeList?.map((entry) => entry.label) ?? [];
    expect(labels).toContain("Payal-B");
    expect(labels).not.toContain("Kamarbandh");
  });
});

describe("item texts named like Object.prototype properties (review fix)", () => {
  it("type, metal and purity for 'constructor', 'toString' and '__proto__' are saved and read back", async () => {
    const fields = { ...COLUMNS, "item.metalType": undefined, "item.purity": undefined };
    const id = await staged([line({ No: "1", Item: "constructor" }), line({ No: "2", Item: "toString" }), line({ No: "3", Item: "__proto__" })], "ROW_PER_PLEDGE", fields);
    const open = stageOf((await api.read(id, "?itemTypes=1")).body).itemTypeLines as unknown as { key: string; needsType: boolean; needsMetal: boolean }[];
    expect(open.map((entry) => [entry.key, entry.needsType, entry.needsMetal])).toEqual([
      ["constructor", true, true],
      ["tostring", true, true],
      ["proto", true, true],
    ]);
    const saved = await api.answers(id, {
      itemTypes: { constructor: { action: "CREATE", label: "Constructor" }, tostring: { action: "MAP", label: "Ring" }, proto: { action: "CREATE", label: "__proto__" } },
      metalByType: { constructor: "GOLD", tostring: "SILVER", proto: "GOLD" },
      purity: {
        mode: "TABLE",
        rows: [
          { itemType: "Constructor", metal: "GOLD", purity: "91.6" },
          { itemType: "Ring", metal: "SILVER", purity: "80" },
          { itemType: "__proto__", metal: "GOLD", purity: "75" },
        ],
      },
    });
    expect(saved.status).toBe(200);
    const stored = JSON.parse(JSON.stringify(importRow(id).fileAnswers)) as { itemTypes: object; metalByType: object };
    expect(Object.keys(stored.itemTypes)).toEqual(["constructor", "tostring", "proto"]);
    expect(Object.keys(stored.metalByType)).toEqual(["constructor", "tostring", "proto"]);

    const read = await api.read(id, "?itemTypes=1");
    const lines = stageOf(read.body).itemTypeLines as unknown as { key: string; decided: string; labels: string[]; needsMetal: boolean }[];
    expect(lines.map((entry) => [entry.key, entry.decided, entry.labels, entry.needsMetal])).toEqual([
      ["constructor", "CREATE", ["Constructor"], false],
      ["tostring", "MAP", ["Ring"], false],
      ["proto", "CREATE", ["__proto__"], false],
    ]);
    expect([2, 3, 4].map((rowNumber) => itemValues(rowNumber)?.values).map((values) => [values?.itemType, values?.metalType, values?.purity])).toEqual([
      ["Constructor", "GOLD", "91.6"],
      ["Ring", "SILVER", "80"],
      ["__proto__", "GOLD", "75"],
    ]);
    expect(stageOf(read.body).openQuestions.map((question) => question.id)).not.toContain("ITEM_SETUP");
  });
});
