// Commit, resume and undo routes against the in-memory database: what each
// state allows, and that a started commit freezes the staged import. The
// writes into the real tables are tested against import-dev
// (tests/import/commit.db.test.ts). Guard states and cross-tenant denial of
// these four routes run in access.test.ts with every other import route.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import { addShop, db, hooks, resetDb } from "./fakeDb";
import { STAGING_MUTATIONS, api, line, staged } from "./harness";

const importRow = (id: string) => db.imports.find((entry) => entry.id === id) as { status: string; revision: number; error: string | null };

beforeEach(() => {
  resetDb();
  addShop("clerk_a", "user_a");
  session.clerkUserId = "clerk_a";
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
  vi.stubEnv("AI_BASE_URL", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("start", () => {
  it("a clean import goes IN_REVIEW → COMMITTING, with the totals", async () => {
    const id = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]);
    const before = importRow(id).revision;
    const reply = await api.commit(id);
    expect(reply).toEqual({ status: 200, body: { status: "COMMITTING", revision: before + 1, total: { customers: 2, pledges: 2, items: 2 } } });
    expect(importRow(id).status).toBe("COMMITTING");
  });

  it("refused while anything blocks: 409 with the blockers, and the import stays in review", async () => {
    const id = await staged([line({ Amount: "abc" })]);
    const reply = await api.commit(id);
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ code: "BLOCKED", blockers: { blocked: true, errors: 1 } });
    expect(importRow(id).status).toBe("IN_REVIEW");
  });

  it("is staged again with the shop's data as it is now: a customer added since the review blocks", async () => {
    const id = await staged([line()]);
    expect((await api.read(id)).body.stage).toMatchObject({ blockers: { blocked: false } });
    db.customers.push({ id: "cust_new", userId: "user_a", name: "Ramesh Barde", region: "Khargone", deletedAt: null });

    const reply = await api.commit(id);
    expect(reply).toMatchObject({ status: 409, body: { code: "BLOCKED", blockers: { blocked: true, openSteps: 1 } } });
    // The owner now sees the new question.
    expect((await api.read(id)).body.stage).toMatchObject({ openQuestions: [{ kind: "DUPLICATE_PEOPLE" }] });
  });

  it("a second start of the same import is refused", async () => {
    const id = await staged([line()]);
    expect((await api.commit(id)).status).toBe(200);
    expect(await api.commit(id)).toMatchObject({ status: 409, body: { code: "NOT_IN_REVIEW" } });
    expect(importRow(id).status).toBe("COMMITTING");
  });

  it("only one import per shop can be committing", async () => {
    const first = await staged([line()]);
    const second = await staged([line({ No: "A-102", Name: "Lata Kushwaha" })]);
    expect((await api.commit(first)).status).toBe(200);
    expect(await api.commit(second)).toMatchObject({ status: 409, body: { code: "COMMIT_IN_PROGRESS" } });
    expect(importRow(second).status).toBe("IN_REVIEW");
  });

  it("refused while another import of the shop has stopped part-way: it is resumed or undone first", async () => {
    const stopped = await staged([line()]);
    const next = await staged([line({ No: "A-102", Name: "Lata Kushwaha" })]);
    importRow(stopped).status = "FAILED";
    expect(await api.commit(next)).toEqual({
      status: 409,
      body: { error: "Another import stopped part-way. Resume or undo it first.", code: "OTHER_IMPORT_FAILED" },
    });
    expect(importRow(next).status).toBe("IN_REVIEW");
    importRow(stopped).status = "UNDONE";
    expect((await api.commit(next)).status).toBe(200);
  });

  it("another shop's stopped import does not block this shop", async () => {
    const mine = await staged([line()]);
    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_b";
    importRow(await staged([line()])).status = "FAILED";
    session.clerkUserId = "clerk_a";
    expect((await api.commit(mine)).status).toBe(200);
  });

  it("an undo that ended while the start was under way makes it a 409, so the next start stages again", async () => {
    const undone = await staged([line()]);
    importRow(undone).status = "COMMITTED";
    const id = await staged([line({ No: "A-102", Name: "Lata Kushwaha" })]);
    // After the re-stage, just before the start's transaction.
    hooks.beforeTransaction = () => {
      importRow(undone).status = "UNDONE";
    };
    expect(await api.commit(id)).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    expect(importRow(id).status).toBe("IN_REVIEW");
    expect((await api.commit(id)).status).toBe(200);
  });

  it("another shop's running commit does not block this shop", async () => {
    const mine = await staged([line()]);
    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_b";
    const theirs = await staged([line()]);
    expect((await api.commit(theirs)).status).toBe(200);
    session.clerkUserId = "clerk_a";
    expect((await api.commit(mine)).status).toBe(200);
  });

  it("an import with nothing left to import is refused", async () => {
    const id = await staged([line()]);
    await api.exclude(id, { action: "exclude", rowRef: "pledge:2" });
    expect(await api.commit(id)).toMatchObject({ status: 409, body: { code: "NOTHING_TO_IMPORT" } });
  });
});

describe("while COMMITTING", () => {
  it.each(STAGING_MUTATIONS)("%s is refused and nothing staged changes", async (_name, call) => {
    const id = await staged([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]);
    expect((await api.commit(id)).status).toBe(200);
    const before = structuredClone(db);
    const reply = await call(id);
    expect(reply.status).toBe(409);
    expect(db).toEqual(before);
  });

  it.each(["FAILED", "COMMITTED", "UNDONE"])("the same holds for a %s import", async (status) => {
    const id = await staged([line()]);
    importRow(id).status = status;
    const before = structuredClone(db);
    for (const [, call] of STAGING_MUTATIONS) expect((await call(id)).status).toBe(409);
    expect(db).toEqual(before);
  });
});

describe("chunk, resume and undo need the right state", () => {
  it("a chunk is refused unless the import is committing", async () => {
    const id = await staged([line()]);
    for (const status of ["IN_REVIEW", "FAILED", "UNDONE"]) {
      importRow(id).status = status;
      expect(await api.chunk(id)).toMatchObject({ status: 409, body: { code: "NOT_COMMITTING" } });
    }
  });

  it("resume: only a FAILED import, back to COMMITTING with its error cleared", async () => {
    const id = await staged([line()]);
    expect(await api.resume(id)).toMatchObject({ status: 409, body: { code: "NOT_FAILED" } });
    Object.assign(importRow(id), { status: "FAILED", error: "The import stopped. Nothing was lost. Resume to continue." });
    expect(await api.resume(id)).toEqual({ status: 200, body: { status: "COMMITTING" } });
    expect(importRow(id)).toMatchObject({ status: "COMMITTING", error: null });
  });

  it("resume is refused while another import of the shop is committing", async () => {
    const failed = await staged([line()]);
    const other = await staged([line({ No: "A-102", Name: "Lata Kushwaha" })]);
    expect((await api.commit(other)).status).toBe(200);
    importRow(failed).status = "FAILED";
    expect(await api.resume(failed)).toMatchObject({ status: 409, body: { code: "COMMIT_IN_PROGRESS" } });
    expect(importRow(failed).status).toBe("FAILED");
  });

  it("undo is refused unless the import was committed or failed", async () => {
    const id = await staged([line()]);
    for (const status of ["IN_REVIEW", "COMMITTING", "UNDONE"]) {
      importRow(id).status = status;
      expect(await api.undo(id)).toMatchObject({ status: 409, body: { code: "NOT_UNDOABLE" } });
    }
  });
});
