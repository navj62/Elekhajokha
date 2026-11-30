// Phase 5 read additions for the screens: GET samples, the read route's
// error / commitCounts / committedAt, and the list's `undoable`.
// Cross-tenant, flag-off and allowlist denial of the samples route are in
// access.test.ts (ROUTES_WITH_ID).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import { addShop, db, resetDb } from "./fakeDb";
import { HEADERS, api, csv, line, staged } from "./harness";

beforeEach(() => {
  resetDb();
  addShop("clerk_a", "user_a");
  session.clerkUserId = "clerk_a";
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
  vi.stubEnv("AI_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const importRow = (id: string) => {
  const row = db.imports.find((entry) => entry.id === id);
  if (!row) throw new Error("no import");
  return row;
};

describe("GET samples", () => {
  it("every header, at most 3 distinct non-empty values, in sheet order", async () => {
    const lines = [
      line({ Name: "Asha" }),
      line({ Name: "Asha" }),
      line({ Name: "" }),
      line({ Name: "Bina" }),
      line({ Name: "Chitra" }),
      line({ Name: "Divya" }),
    ];
    const id = String((await api.upload(csv(lines))).body.importId);
    const reply = await api.samples(id);
    expect(reply.status).toBe(200);
    const columns = reply.body.columns as { header: string; values: string[] }[];
    expect(columns.map((column) => column.header)).toEqual(HEADERS);
    expect(columns.find((column) => column.header === "Name")?.values).toEqual(["Asha", "Bina", "Chitra"]);
    for (const column of columns) expect(column.values.length).toBeLessThanOrEqual(3);
  });

  it("reads only the first 50 data rows", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => line({ No: `A-${i + 1}`, Name: i < 50 ? "Same Name" : `Late ${i}` }));
    const id = String((await api.upload(csv(lines))).body.importId);
    const columns = (await api.samples(id)).body.columns as { header: string; values: string[] }[];
    expect(columns.find((column) => column.header === "Name")?.values).toEqual(["Same Name"]);
  });

  it("works while UPLOADED, MAPPED and IN_REVIEW; 409 NOT_OPEN once committing or later; 404 when discarded", async () => {
    const id = await staged([line()]);
    expect((await api.samples(id)).status).toBe(200);
    for (const status of ["COMMITTING", "COMMITTED", "FAILED", "UNDONE"]) {
      importRow(id).status = status;
      expect(await api.samples(id)).toMatchObject({ status: 409, body: { code: "NOT_OPEN" } });
    }
    importRow(id).status = "DISCARDED";
    expect((await api.samples(id)).status).toBe(404);
  });
});

describe("GET read: error, commitCounts, committedAt", () => {
  it("before a commit all three are null", async () => {
    const id = await staged([line()]);
    expect((await api.read(id)).body).toMatchObject({ error: null, commitCounts: null, committedAt: null });
  });

  it("the stored failure message only while FAILED", async () => {
    const id = await staged([line()]);
    Object.assign(importRow(id), { status: "FAILED", error: "The import stopped. Resume to continue." });
    expect((await api.read(id)).body).toMatchObject({ status: "FAILED", error: "The import stopped. Resume to continue." });

    importRow(id).status = "UNDONE";
    expect((await api.read(id)).body.error).toBeNull();
  });

  it("undoable on the read route follows the list's rule", async () => {
    const id = await staged([line()]);
    expect((await api.read(id)).body.undoable).toBe(false);
    importRow(id).status = "COMMITTED";
    db.importedRecords.push({ id: "rec-a", importId: id, createdAt: new Date("2026-11-01T10:00:00Z") });
    expect((await api.read(id)).body.undoable).toBe(true);

    const newer = await staged([line({ Name: "Lata Kushwaha" })]);
    importRow(newer).status = "COMMITTED";
    db.importedRecords.push({ id: "rec-b", importId: newer, createdAt: new Date("2026-11-02T10:00:00Z") });
    expect((await api.read(id)).body.undoable).toBe(false);
    expect((await api.read(newer)).body.undoable).toBe(true);
  });

  it("a committed import returns its counts and time", async () => {
    const id = await staged([line()]);
    const counts = { customersCreated: 1, customersLinked: 0, pledges: 1, items: 1, itemTypesCreated: 0, rowsExcluded: 0 };
    const committedAt = new Date("2026-11-30T10:00:00.000Z");
    Object.assign(importRow(id), { status: "COMMITTED", counts, committedAt });
    expect((await api.read(id)).body).toMatchObject({ commitCounts: counts, committedAt: committedAt.toISOString() });
  });
});

describe("GET list: undoable", () => {
  const record = (importId: string, at: string) =>
    db.importedRecords.push({ id: `rec-${db.importedRecords.length}`, importId, createdAt: new Date(at) });

  const undoableOf = async () =>
    Object.fromEntries(((await api.list()).body.imports as { id: string; undoable: boolean }[]).map((entry) => [entry.id, entry.undoable]));

  it("only the latest import that wrote anything", async () => {
    const older = await staged([line()]);
    const newer = await staged([line({ Name: "Lata Kushwaha" })]);
    Object.assign(importRow(older), { status: "COMMITTED" });
    Object.assign(importRow(newer), { status: "COMMITTED" });
    record(older, "2026-11-01T10:00:00Z");
    record(newer, "2026-11-02T10:00:00Z");
    expect(await undoableOf()).toEqual({ [older]: false, [newer]: true });

    // Undoing the newer one makes the older one the latest.
    importRow(newer).status = "UNDONE";
    expect(await undoableOf()).toEqual({ [older]: true, [newer]: false });
  });

  it("nothing while another import is COMMITTING; only the FAILED one while one is FAILED", async () => {
    const done = await staged([line()]);
    const other = await staged([line({ Name: "Lata Kushwaha" })]);
    importRow(done).status = "COMMITTED";
    record(done, "2026-11-01T10:00:00Z");

    importRow(other).status = "COMMITTING";
    expect(await undoableOf()).toEqual({ [done]: false, [other]: false });

    importRow(other).status = "FAILED";
    record(other, "2026-11-02T10:00:00Z");
    expect(await undoableOf()).toEqual({ [done]: false, [other]: true });
  });

  it("a FAILED import that wrote nothing can be undone", async () => {
    const id = await staged([line()]);
    importRow(id).status = "FAILED";
    expect(await undoableOf()).toEqual({ [id]: true });
  });

  it("imports in review are never undoable, and another shop's imports never count", async () => {
    const mine = await staged([line()]);
    importRow(mine).status = "COMMITTED";
    record(mine, "2026-11-01T10:00:00Z");

    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_b";
    const theirs = await staged([line()]);
    importRow(theirs).status = "COMMITTING";
    record(theirs, "2026-11-05T10:00:00Z");

    session.clerkUserId = "clerk_a";
    const inReview = await staged([line({ Name: "Lata Kushwaha" })]);
    expect(await undoableOf()).toEqual({ [mine]: true, [inReview]: false });
  });
});
