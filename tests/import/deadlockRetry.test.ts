// Undo and a commit chunk are retried when Postgres cancels them to resolve a
// deadlock (40P01), up to 3 times with a short random backoff. No database:
// prisma.$transaction is replaced by a fake that throws the injected error.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const fake = vi.hoisted(() => ({
  transactions: 0,
  /** What the next transactions throw, in order; after that they return `result`. */
  errors: [] as unknown[],
  result: null as unknown,
  failed: [] as { status: string; error: string }[],
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async () => {
      fake.transactions += 1;
      if (fake.errors.length > 0) throw fake.errors.shift();
      return fake.result;
    },
    import: {
      findFirst: async () => ({ id: "import-1", status: "COMMITTING", counts: null, error: null, committedAt: null, undoneAt: null }),
      updateMany: async ({ data }: { data: { status: string; error: string } }) => {
        fake.failed.push({ status: data.status, error: data.error });
        return { count: 1 };
      },
    },
  },
}));

const store = await import("../../lib/import/commit/store");
const service = await import("../../lib/import/commit/service");
const { DEADLOCK_RETRIES, backoffMs, isDeadlock, retryOnDeadlock } = await import("../../lib/import/commit/deadlock");

/** A 40P01 as it arrives from Prisma 7 with the Neon adapter: from a model call, and from a raw query. */
const cause = { originalCode: "40P01", originalMessage: "deadlock detected", kind: "postgres", code: "40P01", severity: "ERROR" };
const fromModel = () => Object.assign(new Error("deadlock detected"), { name: "DriverAdapterError", cause });
const fromRaw = () =>
  new Prisma.PrismaClientKnownRequestError("Raw query failed. Code: `40P01`. Message: `deadlock detected`", {
    code: "P2010",
    clientVersion: "7.8.0",
    meta: { driverAdapterError: fromModel() },
  });

beforeEach(() => {
  fake.transactions = 0;
  fake.errors = [];
  fake.result = null;
  fake.failed = [];
});

describe("recognising a deadlock", () => {
  it("a 40P01 from a model call and from a raw query", () => {
    expect(isDeadlock(fromModel())).toBe(true);
    expect(isDeadlock(fromRaw())).toBe(true);
    expect(isDeadlock({ code: "40P01" })).toBe(true);
  });

  it("nothing else", () => {
    for (const other of [new Error("deadlock detected"), { code: "P2003" }, { code: "P2028" }, null, undefined, "40P01", Object.assign(new Error("x"), { cause: { originalCode: "23503" } })]) {
      expect(isDeadlock(other)).toBe(false);
    }
  });

  it("the wait is short, random, and grows with the attempt", () => {
    expect(DEADLOCK_RETRIES).toBe(3);
    for (let attempt = 1; attempt <= DEADLOCK_RETRIES; attempt += 1) {
      expect(backoffMs(attempt, () => 0)).toBeGreaterThan(0);
      expect(backoffMs(attempt, () => 0.999)).toBeLessThanOrEqual(1_000);
      expect(backoffMs(attempt, () => 0)).toBeLessThan(backoffMs(attempt, () => 0.999));
    }
  });
});

describe("deadline", () => {
  it("does not retry when the deadline has already passed", async () => {
    let calls = 0;
    const err = fromRaw();
    await expect(retryOnDeadlock(() => { calls += 1; throw err; }, Date.now() - 1)).rejects.toBe(err);
    expect(calls).toBe(1);
  });

  it("retries normally when the deadline is in the future", async () => {
    let calls = 0;
    const result = { ok: true } as const;
    await expect(
      retryOnDeadlock(async () => { calls += 1; if (calls < 2) throw fromRaw(); return result; }, Date.now() + 60_000),
    ).resolves.toBe(result);
    expect(calls).toBe(2);
  });
});

describe("undo", () => {
  it.each([
    ["a model call", fromModel],
    ["a raw query", fromRaw],
  ])("is run again after a deadlock in %s, and succeeds", async (_name, deadlock) => {
    fake.errors = [deadlock(), deadlock(), deadlock()];
    fake.result = { pledges: 2, customers: 1, itemTypes: 0, itemTypesKept: 0 };
    expect(await store.undoImport("user-1", "import-1")).toEqual(fake.result);
    expect(fake.transactions).toBe(4);
  });

  it("gives up after 3 retries, with a clear message", async () => {
    fake.errors = [fromRaw(), fromRaw(), fromRaw(), fromRaw(), fromRaw()];
    await expect(store.undoImport("user-1", "import-1")).rejects.toMatchObject({
      status: 503,
      code: "UNDO_BUSY",
      message: "Other changes were being saved at the same time. Nothing was removed. Try the undo again.",
    });
    expect(fake.transactions).toBe(4);
  });

  it("no other error is retried", async () => {
    const other = new Prisma.PrismaClientKnownRequestError("fk", { code: "P2003", clientVersion: "7.8.0" });
    fake.errors = [other];
    await expect(store.undoImport("user-1", "import-1")).rejects.toBe(other);
    expect(fake.transactions).toBe(1);
  });
});

describe("a commit chunk", () => {
  it("is run again after a deadlock: the import is never marked FAILED", async () => {
    fake.errors = [fromModel(), fromRaw()];
    fake.result = { status: "COMMITTED", done: true, progress: { pledges: { done: 1, total: 1 }, customers: { done: 1, total: 1 } } };
    expect(await service.runChunk("user-1", "import-1")).toEqual(fake.result);
    expect(fake.transactions).toBe(3);
    expect(fake.failed).toEqual([]);
  });

  it("is marked FAILED only after 3 retries, with a clear message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fake.errors = [fromModel(), fromModel(), fromModel(), fromModel()];
    await expect(service.runChunk("user-1", "import-1")).rejects.toMatchObject({ status: 500, code: "COMMIT_FAILED", extra: { reason: "BUSY" } });
    expect(fake.transactions).toBe(4);
    expect(fake.failed).toEqual([{ status: "FAILED", error: "Other changes were being saved at the same time, so the import stopped. Nothing was lost. Resume to continue." }]);
    // The log carries the code and the class name only.
    expect(JSON.stringify(log.mock.calls)).not.toContain("deadlock detected");
    log.mockRestore();
  });
});
