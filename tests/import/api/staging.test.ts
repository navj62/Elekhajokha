// Answers, row edits, exclusions, row answers, placements, read and discard.
// After ANY change the import is staged again and the stored result replaced,
// so no stale issue or check is ever stored.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import type { Table } from "../../../lib/import/parse";
import { STAGE_TX } from "../../../lib/import/review/store";
import { getImportBlockers, stageImport } from "../../../lib/import/stage";
import type { ImportIssue } from "../../../lib/import/types";
import { addShop, db, hooks, resetDb } from "./fakeDb";
import { type Reply, api, csv, fullMapping, line, staged } from "./harness";

type Stored = { kind: string; rowNumber: number; pledgeRef: string | null; issues: ImportIssue[]; data: { rowRef: string; values: Record<string, unknown> } };
const stored = () => db.importRows as unknown as Stored[];
const storedIssues = () => stored().flatMap((row) => row.issues);
const valuesOf = (kind: string, rowNumber: number) => stored().find((row) => row.kind === kind && row.rowNumber === rowNumber)?.data.values;
const questionIds = (reply: Reply) => (reply.body.openQuestions as { id: string }[]).map((q) => q.id);

const blankCustomer = { Name: "", Town: "", Address: "" };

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

describe("state", () => {
  it("answers and row changes are refused before the mapping is confirmed", async () => {
    const id = String((await api.upload(csv([line()]))).body.importId);
    for (const reply of [
      await api.answers(id, { invalidMobiles: true }),
      await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "X" }),
      await api.exclude(id, { action: "exclude", rowRef: "pledge:2" }),
    ]) {
      expect(reply).toMatchObject({ status: 409, body: { code: "NOT_IN_REVIEW" } });
    }
    expect(db.importRowChanges).toEqual([]);
  });

  it("bodies are strict: an unknown key or a bad value is a 400 and nothing changes", async () => {
    const id = await staged([line()]);
    const before = structuredClone(db);
    expect((await api.answers(id, { somethingElse: 1 })).status).toBe(400);
    expect((await api.answers(id, { rateUnit: "WEEKLY" })).status).toBe(400);
    expect((await api.edit(id, { rowRef: "customer:2", field: "customer.id", value: "x" })).status).toBe(400);
    expect((await api.edit(id, { rowRef: "2", field: "customer.name", value: "x" })).status).toBe(400);
    expect((await api.read(id, "?pageSize=5000")).status).toBe(400);
    expect(db).toEqual(before);
  });

  it("two changes computed from the same revision: the second is a 409, never a silent overwrite", async () => {
    const id = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]);
    // Another request commits between this one's read and its write.
    hooks.beforeTransaction = () => {
      const row = db.imports.find((entry) => entry.id === id);
      if (row) row.revision = (row.revision as number) + 1;
    };
    const reply = await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Changed" });
    expect(reply).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    expect(db.importRowChanges).toEqual([]);
    expect(valuesOf("CUSTOMER", 2)?.name).toBe("Ramesh Barde");
  });

  it("the re-stage transaction has an explicit timeout", () => {
    expect(STAGE_TX).toEqual({ timeout: 15_000, maxWait: 5_000 });
  });
});

describe("edits", () => {
  it("an edit fixes an error, and survives later answers and re-stages", async () => {
    const id = await staged(
      [line({ Amount: "abc", Item: "Tops" }), line({ No: "A-102", Name: "Lata Kushwaha" })],
    );
    expect((await api.read(id)).body.stage).toMatchObject({ blockers: { errors: 1, openSteps: 1 } });

    const edited = await api.edit(id, { rowRef: "pledge:2", field: "pledge.loanAmount", value: "7,500" });
    expect(edited.body).toMatchObject({ blockers: { errors: 0, openSteps: 1 } });
    expect(valuesOf("PLEDGE", 2)?.loanAmount).toBe("7500");

    // A later answer re-stages everything; the edit is applied again.
    const answered = await api.answers(id, { itemTypes: { tops: { action: "MAP", label: "Earrings" } } });
    expect(answered.body).toMatchObject({ blockers: { blocked: false } });
    expect(valuesOf("PLEDGE", 2)?.loanAmount).toBe("7500");
    expect(valuesOf("ITEM", 2)?.itemType).toBe("Earrings");

    // Reset: back to the file's value, and its error.
    const reset = await api.edit(id, { rowRef: "pledge:2", field: "pledge.loanAmount", reset: true });
    expect(reset.body).toMatchObject({ blockers: { errors: 1 } });
    expect(db.importRowChanges).toEqual([]);
  });

  it("an invalid edit is stored and reported as an error on that row", async () => {
    const id = await staged([line()]);
    const reply = await api.edit(id, { rowRef: "item:2", field: "item.grossWeight", value: "heavy" });
    expect(reply.body).toMatchObject({ blockers: { blocked: true, errors: 1 } });
    expect(storedIssues()).toMatchObject([{ rowRef: "item:2", field: "grossWeight", kind: "error" }]);
  });

  it("an edit of a customer with several rows keeps them one customer", async () => {
    const id = await staged([line(), line({ No: "A-102" }), line({ No: "A-103", Name: "Lata Kushwaha" })]);
    const reply = await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Ramesh Patel" });
    expect(reply.body).toMatchObject({ counts: { customers: 2, pledges: 3 } });
    expect(db.importRowChanges.map((change) => change.rowNumber).sort()).toEqual([2, 3]);
  });

  it("a field that is not on that kind of row, or a row that does not exist, is a 409", async () => {
    const id = await staged([line()]);
    expect(await api.edit(id, { rowRef: "customer:2", field: "pledge.loanAmount", value: "1" })).toMatchObject({
      status: 409,
      body: { code: "FIELD_NOT_ON_ROW" },
    });
    expect(await api.edit(id, { rowRef: "customer:99", field: "customer.name", value: "X" })).toMatchObject({
      status: 409,
      body: { code: "ROW_NOT_FOUND" },
    });
  });
});

describe("no stale issue or check is stored", () => {
  // Same name and same pledge number in two towns: "Needs your check" on the pledge until the line is answered.
  const LINES = [line(), line({ Town: "Sanawad", Item: "Chain" }), line({ No: "A-102", Name: "Lata Kushwaha" })];

  it("a stored check disappears once its line is answered", async () => {
    const id = await staged(LINES, "ROW_PER_ITEM");
    expect(storedIssues().filter((issue) => issue.kind === "check")).toHaveLength(1);
    const before = await api.read(id);
    expect(before.body.stage).toMatchObject({ counts: { needsCheck: 1 }, blockers: { checks: 1, blocked: true } });

    const line0 = (before.body.stage as { openQuestions: { peopleRows?: { subject: string }[] }[] }).openQuestions[0]?.peopleRows?.[0];
    const answered = await api.answers(id, { samePerson: { [String(line0?.subject)]: true } });
    expect(answered.body).toMatchObject({ counts: { needsCheck: 0 }, blockers: { checks: 0, blocked: false } });
    expect(storedIssues().filter((issue) => issue.kind === "check")).toEqual([]);
  });

  it("what the read route reports is getImportBlockers of a fresh run, and the stored rows are that run's rows", async () => {
    const id = await staged(LINES, "ROW_PER_ITEM");
    await api.edit(id, { rowRef: "pledge:4", field: "pledge.loanAmount", value: "x" });

    const source = db.importSources[0] as { table: Table };
    const fresh = stageImport({
      table: source.table,
      merges: [],
      mapping: fullMapping("ROW_PER_ITEM"),
      answers: {},
      context: {
        itemTypes: db.pledgeItemTypes.map((type) => ({ id: String(type.id), label: String(type.label), isDefault: true })),
        existingCustomers: [],
      },
      rowChanges: { overrides: new Map([[4, { "pledge.loanAmount": "x" }]]) },
    });
    const read = await api.read(id);
    const stage = read.body.stage as { blockers: unknown; counts: unknown };
    expect(stage.blockers).toEqual(getImportBlockers(fresh));
    expect(stage.blockers).toMatchObject({ blocked: true, errors: 1, checks: 1 });
    expect(stage.counts).toEqual(fresh.counts);
    expect(storedIssues()).toHaveLength(fresh.counts.errors + fresh.counts.needsCheck + fresh.counts.rowQuestions);
  });

  it("a customer added to the shop after staging is asked about at the next change", async () => {
    const id = await staged([line()]);
    db.customers.push({ id: "cust_1", userId: "user_a", name: "ramesh  BARDE", region: "Khargone", deletedAt: null });
    db.customers.push({ id: "cust_gone", userId: "user_a", name: "Ramesh Barde", region: "Old", deletedAt: new Date() });
    const reply = await api.answers(id, {});
    expect(questionIds(reply)).toEqual(["DUPLICATE_PEOPLE"]);
    const linked = await api.answers(id, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust_1" } } });
    expect(linked.body).toMatchObject({ counts: { customersLinked: 1 }, blockers: { blocked: false } });
    // A deleted customer can never be linked.
    expect((await api.answers(id, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust_gone" } } })).status).toBe(400);
  });
});

describe("exclude and include", () => {
  it("excluding a pledge that is the customer's only row drops the customer too; including brings both back", async () => {
    const id = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha", Amount: "abc" })]);
    const excluded = await api.exclude(id, { action: "exclude", rowRef: "pledge:3" });
    expect(excluded.body).toMatchObject({ counts: { customers: 1, pledges: 1, errors: 0 }, excludedRows: 1, blockers: { blocked: false } });

    const page = await api.read(id, "?kind=EXCLUDED");
    expect(page.body.rows).toMatchObject({ total: 1, rows: [{ rowNumber: 3, scope: "ROW", cells: { Name: "Lata Kushwaha" } }] });

    const included = await api.exclude(id, { action: "include", rowNumbers: [3] });
    expect(included.body).toMatchObject({ counts: { customers: 2, pledges: 2, errors: 1 }, excludedRows: 0 });
  });

  it("excluding a customer excludes all their rows and their pledges' rows", async () => {
    const lines = [line(), line({ ...blankCustomer, No: "", Date: "", Amount: "", Item: "Chain" }), line({ No: "A-102", Name: "Lata Kushwaha" }), line({ No: "A-103" })];
    const id = await staged(lines, "ROW_PER_ITEM");
    const reply = await api.exclude(id, { action: "exclude", rowRef: "customer:2" });
    expect(reply.body).toMatchObject({ counts: { customers: 1, pledges: 1, items: 1 }, excludedRows: 3 });
    expect(db.importRowChanges.map((change) => change.rowNumber).sort()).toEqual([2, 3, 5]);
  });

  it("one item of a pledge with several items is dropped on its own; the last item is not", async () => {
    const id = await staged([line(), line({ Item: "Chain" })], "ROW_PER_ITEM");
    const reply = await api.exclude(id, { action: "exclude", rowRef: "item:2" });
    expect(reply.body).toMatchObject({ counts: { pledges: 1, items: 1 }, blockers: { blocked: false } });
    expect(db.importRowChanges).toMatchObject([{ rowNumber: 2, kind: "EXCLUDE", value: "ITEM" }]);
    expect(await api.exclude(id, { action: "exclude", rowRef: "item:3" })).toMatchObject({ status: 409, body: { code: "LAST_ITEM" } });
  });
});

describe("row questions", () => {
  it("heavy gold item: answered once; a later edit of the weight drops the answer", async () => {
    const id = await staged([line({ Gross: "6000", Net: "5500" })]);
    expect((await api.read(id)).body.stage).toMatchObject({ counts: { rowQuestions: 1 }, blockers: { blocked: true } });

    const yes = await api.rowAnswer(id, { rowRef: "item:2", field: "item.grossWeight", choice: "GRAMS" });
    expect(yes.body).toMatchObject({ counts: { rowQuestions: 0 }, blockers: { blocked: false } });

    // The same answer again: the question is no longer open.
    expect(await api.rowAnswer(id, { rowRef: "item:2", field: "item.grossWeight", choice: "GRAMS" })).toMatchObject({
      status: 409,
      body: { code: "NO_SUCH_QUESTION" },
    });

    const edited = await api.edit(id, { rowRef: "item:2", field: "item.grossWeight", value: "7000" });
    expect(edited.body).toMatchObject({ counts: { rowQuestions: 1 } });
    expect(db.importRowChanges.filter((change) => change.kind === "ANSWER")).toEqual([]);
  });

  it("ambiguous purity cell: the chosen reading is applied", async () => {
    const id = await staged([line({ Purity: "30" })]);
    const reply = await api.rowAnswer(id, { rowRef: "item:2", field: "item.purity", choice: "percent" });
    expect(reply.body).toMatchObject({ counts: { rowQuestions: 0 }, blockers: { blocked: false } });
    expect(valuesOf("ITEM", 2)?.purity).toBe("30");
  });

  it("two mobiles in one cell: only one of the two numbers can be chosen", async () => {
    const headers = ["Name", "Town", "Address", "Mobile"];
    const uploaded = await api.upload(csv([["Asha Verma", "Indore", "Main Road", "9876543210 / 9123456789"]], headers));
    const id = String(uploaded.body.importId);
    const fields = { "customer.name": "Name", "customer.region": "Town", "customer.address": "Address", "customer.mobile": "Mobile" };
    expect((await api.confirm(id, "CUSTOMERS_ONLY", fields)).body).toMatchObject({ counts: { rowQuestions: 1 } });

    expect(await api.rowAnswer(id, { rowRef: "customer:2", field: "customer.mobile", choice: "9000000000" })).toMatchObject({
      status: 409,
      body: { code: "NO_SUCH_QUESTION" },
    });
    const reply = await api.rowAnswer(id, { rowRef: "customer:2", field: "customer.mobile", choice: "9123456789" });
    expect(reply.body).toMatchObject({ counts: { rowQuestions: 0 }, blockers: { blocked: false } });
    expect(valuesOf("CUSTOMER", 2)?.mobile).toBe("9123456789");
  });
});

describe("unplaced items", () => {
  const LINES = [
    line(),
    line({ Name: "Suresh Patel", Item: "Chain" }),
    line({ No: "A-102", Name: "Lata Kushwaha" }),
    line({ ...blankCustomer, Item: "Pendant" }),
  ];

  it("are stored as their own kind, never as a pledge, and block the import", async () => {
    const id = await staged(LINES, "ROW_PER_ITEM");
    const unplaced = stored().filter((row) => row.kind === "UNPLACED_ITEM");
    expect(unplaced).toHaveLength(1);
    expect(unplaced[0]).toMatchObject({ rowNumber: 5, pledgeRef: "A-101" });
    const read = await api.read(id, "?kind=UNPLACED_ITEM");
    expect(read.body.stage).toMatchObject({ counts: { unplacedItems: 1 }, blockers: { unplacedItems: 1, blocked: true } });
    const rows = (read.body.rows as { rows: { data: { candidates: { rowRef: string }[] } }[] }).rows;
    expect(rows[0]?.data.candidates.map((candidate) => candidate.rowRef)).toEqual(["pledge:2", "pledge:3"]);
  });

  it("the owner places it into one of its candidate pledges, and can take it out again", async () => {
    const id = await staged(LINES, "ROW_PER_ITEM");
    expect(await api.place(id, { rowRef: "item:5", pledgeRowRef: "pledge:4" })).toMatchObject({ status: 409, body: { code: "NOT_A_CANDIDATE" } });

    const placed = await api.place(id, { rowRef: "item:5", pledgeRowRef: "pledge:3" });
    expect(placed.body).toMatchObject({ counts: { unplacedItems: 0, items: 4 }, blockers: { unplacedItems: 0 } });
    expect(stored().filter((row) => row.kind === "UNPLACED_ITEM")).toEqual([]);

    const undone = await api.place(id, { rowRef: "item:5", pledgeRowRef: null });
    expect(undone.body).toMatchObject({ counts: { unplacedItems: 1 } });
  });

  it("or excludes it", async () => {
    const id = await staged(LINES, "ROW_PER_ITEM");
    const reply = await api.exclude(id, { action: "exclude", rowRef: "item:5" });
    expect(reply.body).toMatchObject({ counts: { unplacedItems: 0, items: 3 }, excludedRows: 1 });
  });
});

describe("read", () => {
  it("returns headers and source metadata, never the parsed table; staged rows are paged", async () => {
    const lines = Array.from({ length: 7 }, (_, i) => line({ No: `A-${i}`, Name: `Person ${i}`, Address: `Lane ${i} Marker` }));
    const id = await staged(lines);

    const plain = await api.read(id);
    expect(plain.status).toBe(200);
    expect(plain.body.source).toEqual({
      headers: expect.any(Array),
      headerRowNumber: 1,
      rowCount: 7,
      skipped: { blank: 0, total: 0, note: 0, repeatedHeader: 0 },
    });
    expect(plain.body).not.toHaveProperty("rows");
    expect(plain.body).not.toHaveProperty("table");
    expect(JSON.stringify(plain.body)).not.toContain("Marker");

    const page = await api.read(id, "?kind=PLEDGE&page=2&pageSize=3");
    const rows = page.body.rows as { total: number; page: number; rows: { rowNumber: number; items: unknown[] }[] };
    expect(rows.total).toBe(7);
    expect(rows.rows.map((row) => row.rowNumber)).toEqual([5, 6, 7]);
    expect(rows.rows.every((row) => row.items.length === 1)).toBe(true);
  });

  it("the 'problems' filter finds a pledge whose only issue is on its item", async () => {
    const id = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha", Gross: "x" })]);
    const page = await api.read(id, "?kind=PLEDGE&filter=problems");
    expect((page.body.rows as { rows: { rowNumber: number }[] }).rows.map((row) => row.rowNumber)).toEqual([3]);
  });
});

describe("discard", () => {
  it("deletes everything that holds file contents and keeps an empty DISCARDED record", async () => {
    const id = await staged([line({ Amount: "abc" })]);
    await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Ramesh Patel" });
    expect((await api.discard(id)).body).toEqual({ status: "DISCARDED" });

    expect(db.importSources).toEqual([]);
    expect(db.importRows).toEqual([]);
    expect(db.importRowChanges).toEqual([]);
    expect(db.imports[0]).toMatchObject({ status: "DISCARDED", fileName: "", mapping: null, fileAnswers: null, staged: null });
    expect(JSON.stringify(db.imports[0])).not.toContain("Ramesh");

    // Gone for every route from now on.
    expect((await api.read(id)).status).toBe(404);
    expect((await api.discard(id)).status).toBe(404);
    expect((await api.answers(id, {})).status).toBe(404);
  });

  it("an import that is being committed or was committed cannot be discarded", async () => {
    const id = await staged([line()]);
    for (const status of ["COMMITTING", "COMMITTED", "FAILED", "UNDONE"]) {
      (db.imports[0] as { status: string }).status = status;
      expect(await api.discard(id)).toMatchObject({ status: 409, body: { code: "NOT_OPEN" } });
    }
    expect(db.importRows.length).toBeGreaterThan(0);
  });
});

describe("errors", () => {
  it("no error body carries a cell value, and a failure logs the error class only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await staged([line({ Name: "Zubeida Marker", Amount: "abc" })]);

    const replies = [
      await api.edit(id, { rowRef: "customer:9", field: "customer.name", value: "Secret Value" }),
      await api.answers(id, { rateUnit: "Secret Value" }),
      await api.rowAnswer(id, { rowRef: "item:2", field: "item.purity", choice: "karat" }),
    ];
    // A database failure in the middle of a change.
    hooks.beforeTransaction = () => {
      throw new Error("connection lost: Zubeida Marker host=secret-host");
    };
    replies.push(await api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Secret Value" }));

    expect(replies.map((reply) => reply.status)).toEqual([409, 400, 409, 500]);
    for (const reply of replies) {
      expect(Object.keys(reply.body).sort()).toEqual(["code", "error"]);
      expect(JSON.stringify(reply.body)).not.toMatch(/Zubeida|Secret Value|secret-host/);
    }
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Zubeida|Secret Value|secret-host/);
  });
});

describe("list", () => {
  it("newest first, paged, discarded excluded; ids, status, file name, times, counts and blockers only", async () => {
    const first = await staged([line({ Name: "Zubeida Marker", Amount: "abc" })]);
    const second = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]);
    const third = await staged([line()]);
    for (const [i, id] of [first, second, third].entries()) {
      const row = db.imports.find((entry) => entry.id === id);
      if (row) row.createdAt = new Date(Date.now() + i * 1000);
    }
    await api.discard(third);

    const page = await api.list();
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ page: 1, pageSize: 20, total: 2 });
    const entries = page.body.imports as Record<string, unknown>[];
    expect(entries.map((entry) => entry.id)).toEqual([second, first]);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(["blockers", "counts", "createdAt", "fileName", "id", "lastActivityAt", "status", "undoable"]);
    expect(entries.every((entry) => entry.undoable === false)).toBe(true);
    expect(entries[1]).toMatchObject({ status: "IN_REVIEW", counts: { errors: 1 }, blockers: { blocked: true, errors: 1 } });
    expect(JSON.stringify(page.body)).not.toMatch(/Zubeida|Lata|Marker|Khargone/);

    const paged = await api.list("?pageSize=1&page=2");
    expect((paged.body.imports as { id: string }[]).map((entry) => entry.id)).toEqual([first]);
    expect(paged.body.total).toBe(2);
  });

  it("an import that is only uploaded has no counts yet; bad queries are a 400", async () => {
    await api.upload(csv([line()]));
    expect((await api.list()).body.imports).toMatchObject([{ status: "UPLOADED", counts: null, blockers: null }]);
    expect((await api.list("?pageSize=500")).status).toBe(400);
    expect((await api.list("?page=0")).status).toBe(400);
    expect((await api.list("?x=1")).status).toBe(400);
  });
});
