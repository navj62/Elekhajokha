// GET /api/import/enabled: the nav entry's server check. No DB read at all.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ clerkUserId: null as string | null, authCalls: 0 }));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => {
    state.authCalls += 1;
    return { userId: state.clerkUserId };
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: () => { throw new Error("the enabled route must not read the database"); } }),
}));

import { GET } from "../../../app/api/import/enabled/route";

const A = "user_2abcdefghijKLMNOP";
const B = "user_2qrstuvwxyzABCDEF";

async function call() {
  const res = await GET();
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("GET /api/import/enabled", () => {
  beforeEach(() => {
    state.clerkUserId = A;
    state.authCalls = 0;
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", A);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("200 { enabled: true } for a listed shop", async () => {
    expect(await call()).toEqual({ status: 200, body: { enabled: true } });
  });

  it("404 for a shop that is not listed", async () => {
    state.clerkUserId = B;
    expect(await call()).toEqual({ status: 404, body: { error: "Not Found", code: "NOT_FOUND" } });
  });

  it("404 when signed out", async () => {
    state.clerkUserId = null;
    expect((await call()).status).toBe(404);
  });

  it("404 with the master switch off, before reading the session", async () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "");
    expect((await call()).status).toBe(404);
    expect(state.authCalls).toBe(0);
  });

  it("* enables every signed-in shop", async () => {
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
    state.clerkUserId = B;
    expect((await call()).status).toBe(200);
  });
});
