// Import routes end to end against the import-dev database: real routes, real
// Prisma, real transactions. Only Clerk's auth() is mocked, and the AI is not
// configured (manual mapping), so nothing leaves the machine.
//
// Opt-in: skipped unless IMPORT_DB_TESTS=1.
//   IMPORT_DB_TESTS=1 npx vitest run tests/import/import.db.test.ts
// Guarded twice: assertDbTarget refuses anything but a dev host, and this file
// refuses anything but the import-dev branch. Every row hangs off throwaway
// `imptest_` users, deleted at the end. Fixtures are made-up people only.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

const RUN = process.env.IMPORT_DB_TESTS === "1";
const IMPORT_DEV_ENDPOINT = "ep-super-poetry-azphjvpi";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));

let prisma: PrismaClient;
let h: typeof import("./api/harness");
let review: {
  store: typeof import("../../lib/import/review/store");
  restage: typeof import("../../lib/import/review/restage");
};

const RUN_TAG = `imptest_${Date.now().toString(36)}`;
const users: { id: string; clerkUserId: string }[] = [];

async function shop(tag: string) {
  const clerkUserId = `${RUN_TAG}_${tag}`;
  const user = await prisma.user.create({
    data: { clerkUserId, username: clerkUserId, subscriptionStatus: "active", subscriptionEndDate: new Date("2099-01-01T00:00:00Z") },
    select: { id: true, clerkUserId: true },
  });
  users.push(user);
  return user;
}
const as = (user: { clerkUserId: string }) => {
  session.clerkUserId = user.clerkUserId;
};

describe.skipIf(!RUN)("import routes against import-dev", () => {
  beforeAll(async () => {
    await import("dotenv/config");
    const { assertDbTarget } = await import("@/lib/dbGuard");
    assertDbTarget(process.env.DATABASE_URL, "tests/import/import.db.test.ts");
    const host = new URL(process.env.DATABASE_URL ?? "").hostname;
    if (!host.startsWith(IMPORT_DEV_ENDPOINT)) throw new Error("import DB tests run only on the import-dev branch");

    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");

    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
    vi.stubEnv("AI_BASE_URL", "");
    vi.stubEnv("AI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    prisma = (await import("@/lib/prisma")).prisma;
    h = await import("./api/harness");
    review = {
      store: await import("../../lib/import/review/store"),
      restage: await import("../../lib/import/review/restage"),
    };
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    // imports, sources, rows and row changes cascade from the user.
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    vi.unstubAllEnvs();
  }, 60_000);

  it("upload → map → confirm → answer → edit → re-stage, with what the tables really hold", async () => {
    const owner = await shop("round");
    as(owner);
    const lines = [
      h.line({ Amount: "abc", Item: "Tops" }),
      h.line({ No: "A-102", Name: "Lata Kushwaha", Gross: "6000", Net: "5500" }),
      h.line({ No: "A-103", Name: "Gita Solanki" }),
    ];

    const uploaded = await h.api.upload(h.csv(lines));
    expect(uploaded.status).toBe(201);
    const id = String(uploaded.body.importId);
    const source = await prisma.importSource.findUnique({ where: { importId: id } });
    expect((source?.table as { rows: unknown[] }).rows).toHaveLength(3);

    // No AI configured: manual mapping, not an error, no AI call counted.
    expect((await h.api.propose(id)).body).toEqual({ source: "MANUAL", mapping: null, reason: "NOT_CONFIGURED" });

    const confirmed = await h.api.confirm(id, "ROW_PER_PLEDGE");
    expect(confirmed.body).toMatchObject({
      status: "IN_REVIEW",
      counts: { customers: 3, pledges: 3, items: 3, errors: 1, rowQuestions: 1 },
      blockers: { blocked: true },
    });
    expect(await prisma.importRow.count({ where: { importId: id } })).toBe(9);

    const answered = await h.api.answers(id, { itemTypes: { tops: { action: "MAP", label: "Earrings" } } });
    expect(answered.body).toMatchObject({ openQuestions: [] });

    await h.api.edit(id, { rowRef: "pledge:2", field: "pledge.loanAmount", value: "7,500" });
    const done = await h.api.rowAnswer(id, { rowRef: "item:3", field: "item.grossWeight", choice: "GRAMS" });
    expect(done.body).toMatchObject({ blockers: { blocked: false, errors: 0, checks: 0, openSteps: 0, unplacedItems: 0 } });

    // A later change re-stages everything: the edit and the answers are still applied.
    const excluded = await h.api.exclude(id, { action: "exclude", rowRef: "pledge:4" });
    expect(excluded.body).toMatchObject({ counts: { customers: 2, pledges: 2 }, excludedRows: 1, blockers: { blocked: false } });

    const stored = await prisma.import.findUnique({ where: { id } });
    expect(stored).toMatchObject({ status: "IN_REVIEW", mappingSource: "MANUAL", revision: 5, aiCalledAt: null });
    const rows = await prisma.importRow.findMany({ where: { importId: id }, orderBy: { rowNumber: "asc" } });
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.problemCount === 0 && (row.issues as unknown[]).length === 0)).toBe(true);
    const pledge = rows.find((row) => row.kind === "PLEDGE" && row.rowNumber === 2);
    expect((pledge?.data as { values: { loanAmount: string } }).values.loanAmount).toBe("7500");
    const changes = await prisma.importRowChange.findMany({ where: { importId: id }, orderBy: { rowNumber: "asc" } });
    expect(changes.map((change) => [change.rowNumber, change.kind, change.field, change.value])).toEqual([
      [2, "EDIT", "pledge.loanAmount", "7,500"],
      [3, "ANSWER", "item.grossWeight", "GRAMS"],
      [4, "EXCLUDE", "", "ROW"],
    ]);

    // The read route pages the stored rows and reports the same blockers.
    const read = await h.api.read(id, "?kind=PLEDGE&pageSize=1&page=2");
    expect(read.body.stage).toMatchObject({ blockers: { blocked: false } });
    expect(read.body.rows).toMatchObject({ total: 2, rows: [{ rowNumber: 3 }] });
  }, 120_000);

  it("another shop cannot read, change or discard the import, in the real database", async () => {
    const owner = await shop("owner");
    const other = await shop("other");
    as(owner);
    const id = await h.staged([h.line(), h.line({ No: "A-102", Name: "Lata Kushwaha" })]);
    const before = await prisma.import.findUnique({ where: { id } });

    as(other);
    for (const [name, call] of h.ROUTES_WITH_ID) {
      const reply = await call(id);
      expect([name, reply.status]).toEqual([name, 404]);
    }
    expect(await prisma.import.findUnique({ where: { id } })).toEqual(before);
    expect(await prisma.importRow.count({ where: { importId: id } })).toBe(6);
    expect(await prisma.importRowChange.count({ where: { importId: id } })).toBe(0);
  }, 120_000);

  it("discard clears the file contents and keeps a DISCARDED record that still counts as an upload", async () => {
    const owner = await shop("discard");
    as(owner);
    const id = await h.staged([h.line()]);
    expect((await h.api.discard(id)).status).toBe(200);
    expect(await prisma.importSource.count({ where: { importId: id } })).toBe(0);
    expect(await prisma.importRow.count({ where: { importId: id } })).toBe(0);
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "DISCARDED", fileName: "", mapping: null, staged: null });
    expect(await prisma.import.count({ where: { userId: owner.id } })).toBe(1);
  }, 120_000);

  it("2,000 rows: a change is re-staged and saved inside the transaction limit", async () => {
    const owner = await shop("big");
    as(owner);
    const towns = ["Khargone", "Sanawad", "Barwaha", "Kasrawad"];
    const lines = Array.from({ length: 2000 }, (_, i) =>
      h.line({
        No: `B-${i + 1}`,
        Name: `Person ${i % 1500} Test`,
        Town: towns[i % towns.length] ?? "",
        Address: `Lane ${i % 1500}`,
        Amount: String(1000 + i),
        Item: i % 3 === 0 ? "Chain" : "Ring",
      }),
    );

    let t = performance.now();
    const uploaded = await h.api.upload(h.csv(lines));
    const uploadMs = performance.now() - t;
    expect(uploaded.status).toBe(201);
    const id = String(uploaded.body.importId);

    t = performance.now();
    const confirmed = await h.api.confirm(id, "ROW_PER_PLEDGE");
    const confirmMs = performance.now() - t;
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ counts: { rows: 2000, pledges: 2000, items: 2000 } });

    // The whole request for one row edit: load, stage twice, save.
    t = performance.now();
    const edited = await h.api.edit(id, { rowRef: "pledge:2", field: "pledge.loanAmount", value: "9999" });
    const editMs = performance.now() - t;
    expect(edited.status).toBe(200);

    // The same work in its parts.
    t = performance.now();
    const state = await review.store.loadState(owner.id, id);
    const context = await review.store.loadContext(owner.id);
    const loadMs = performance.now() - t;
    if (!state) throw new Error("no state");

    t = performance.now();
    const result = review.restage.runStage(state, context);
    const stageMs = performance.now() - t;

    t = performance.now();
    const rows = review.restage.flatten(result);
    await review.store.saveStage(owner.id, id, {
      revision: state.revision,
      staged: { source: review.restage.sourceMeta(state.table), stage: review.restage.summarize(result, state.changes) },
      rows,
    });
    const saveMs = performance.now() - t;

    // The Preview's page read, for comparison with the 2,000 distinct texts below (here: 2 Item types lines).
    t = performance.now();
    const page = await h.api.read(id, "?kind=PLEDGE&pageSize=50");
    const pageMs = performance.now() - t;
    expect(page.status).toBe(200);

    const limit = review.store.STAGE_TX.timeout;
    const ms = (value: number) => `${Math.round(value)} ms`;
    console.log(
      [
        `[import timing] 2,000 sheet rows -> ${rows.length} staged rows`,
        `  upload (parse + store sheet):        ${ms(uploadMs)}`,
        `  confirm mapping (stage + save):      ${ms(confirmMs)}`,
        `  one row edit, whole request:         ${ms(editMs)}`,
        `    load sheet, changes, shop context: ${ms(loadMs)}`,
        `    one staging run (CPU):             ${ms(stageMs)}`,
        `    save transaction:                  ${ms(saveMs)}  (limit ${limit} ms)`,
        `  Preview page read (50 rows):         ${ms(pageMs)}`,
      ].join("\n"),
    );
    expect(await prisma.importRow.count({ where: { importId: id } })).toBe(rows.length);
    expect(saveMs).toBeLessThan(limit);
    expect(editMs).toBeLessThan(limit);
  }, 180_000);

  // The Item types step's worst case: every row a different item text, so 2,000 lines stored in
  // Import.staged (read by every import route) and one Save that answers all of them.
  it("2,000 distinct item texts: the step's lines are read and all answered in one save", async () => {
    const owner = await shop("types");
    as(owner);
    const letter = (n: number) => String.fromCharCode(97 + (n % 26));
    const lines = Array.from({ length: 2000 }, (_, i) =>
      h.line({
        No: `T-${i + 1}`,
        Name: `Person ${i % 1500} Test`,
        Amount: String(1000 + i),
        Item: `Item ${letter(i)}${letter(Math.floor(i / 26))}${letter(Math.floor(i / 676))} kind`,
      }),
    );
    const ms = (value: number) => `${Math.round(value)} ms`;
    const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
    const stagedBytes = async (id: string) => {
      const [found] = await prisma.$queryRaw<{ bytes: number }[]>`SELECT octet_length("staged"::text)::int AS "bytes" FROM "imports" WHERE "id" = ${id}`;
      return found?.bytes ?? 0;
    };

    const uploaded = await h.api.upload(h.csv(lines));
    expect(uploaded.status).toBe(201);
    const id = String(uploaded.body.importId);

    let t = performance.now();
    const confirmed = await h.api.confirm(id, "ROW_PER_PLEDGE");
    const confirmMs = performance.now() - t;
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ counts: { pledges: 2000, items: 2000 } });
    expect((confirmed.body.openQuestions as { id: string }[]).map((question) => question.id)).toContain("ITEM_SETUP");
    expect(confirmed.body).not.toHaveProperty("itemTypeLines");
    const bytesOpen = await stagedBytes(id);

    // The Preview's page read: the lines are loaded from the database but left out of the reply.
    t = performance.now();
    const page = await h.api.read(id, "?kind=PLEDGE&pageSize=50");
    const pageMs = performance.now() - t;
    expect(page.status).toBe(200);
    expect(page.body.stage).not.toHaveProperty("itemTypeLines");
    const pageBytes = JSON.stringify(page.body).length;

    // The Item types step's read.
    t = performance.now();
    const read = await h.api.read(id, "?itemTypes=1");
    const readMs = performance.now() - t;
    expect(read.status).toBe(200);
    const stage = read.body.stage as { itemTypeLines: { key: string; cleaned: string; decided: string | null }[] };
    expect(stage.itemTypeLines).toHaveLength(2000);
    expect(stage.itemTypeLines.every((line) => line.decided === null)).toBe(true);
    const readBytes = JSON.stringify(read.body).length;
    const linesBytes = JSON.stringify(stage.itemTypeLines).length;

    // One Save: half the lines to an existing type, half to a new type named as the step pre-fills it.
    const itemTypes = Object.fromEntries(
      stage.itemTypeLines.map((line, i) => [line.key, i % 2 === 0 ? { action: "MAP", label: "Ring" } : { action: "CREATE", label: line.cleaned }]),
    );
    t = performance.now();
    const saved = await h.api.answers(id, { itemTypes });
    const saveMs = performance.now() - t;
    expect(saved.status).toBe(200);
    expect(saved.body).not.toHaveProperty("itemTypeLines");
    expect((saved.body.openQuestions as { id: string }[]).map((question) => question.id)).not.toContain("ITEM_SETUP");
    expect((saved.body.itemTypeList as unknown[]).length).toBeGreaterThanOrEqual(1000);
    const bytesSettled = await stagedBytes(id);

    console.log(
      [
        `[import timing] 2,000 distinct item texts -> ${stage.itemTypeLines.length} Item types lines`,
        `  Import.staged size:                 ${kb(bytesOpen)} open, ${kb(bytesSettled)} settled (the lines alone: ${kb(linesBytes)})`,
        `  confirm mapping, whole request:     ${ms(confirmMs)}`,
        `  Preview page read (50 rows):        ${ms(pageMs)}  (reply ${kb(pageBytes)})`,
        `  Item types read (?itemTypes=1):     ${ms(readMs)}  (reply ${kb(readBytes)})`,
        `  Save of 2,000 answers, whole request: ${ms(saveMs)}`,
      ].join("\n"),
    );
  }, 240_000);
});
