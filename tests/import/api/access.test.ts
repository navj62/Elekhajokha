// Every import route: feature flag, session, account, subscription and tenant
// scope are enforced on the server (proxy.ts only checks sign-in).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import { addShop, db, hooks, resetDb } from "./fakeDb";
import { ROUTES_WITH_ID, type Reply, api, line, staged } from "./harness";

const SOME_ID = "11111111-1111-4111-8111-111111111111";
const ALL_ROUTES: [string, (id: string) => Promise<Reply>][] = [
  ["POST upload", () => api.upload("Name,Town\nA,B\n")],
  ["GET list", () => api.list()],
  ...ROUTES_WITH_ID,
];

beforeEach(() => {
  resetDb();
  session.clerkUserId = null;
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
  vi.stubEnv("AI_BASE_URL", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(ALL_ROUTES)("%s", (_name, call) => {
  it("flag off → 404, like a route that does not exist", async () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "");
    addShop("clerk_a", "user_a");
    session.clerkUserId = "clerk_a";
    const reply = await call(SOME_ID);
    expect(reply).toEqual({ status: 404, body: { error: "Not Found", code: "NOT_FOUND" } });
    expect(hooks.transactions).toBe(0);
  });

  it("shop not on IMPORT_ENABLED_SHOP_IDS → 404 like flag off, and nothing is written", async () => {
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "user_2abcdefghijKLMNOP");
    addShop("clerk_a", "user_a");
    session.clerkUserId = "clerk_a";
    const reply = await call(SOME_ID);
    expect(reply).toEqual({ status: 404, body: { error: "Not Found", code: "NOT_FOUND" } });
    expect(hooks.transactions).toBe(0);
    expect(db.imports).toEqual([]);
  });

  it("no session → 401", async () => {
    expect((await call(SOME_ID)).status).toBe(401);
  });

  it("signed in without an account → 403", async () => {
    session.clerkUserId = "clerk_ghost";
    expect((await call(SOME_ID)).status).toBe(403);
  });

  it("suspended account → 403", async () => {
    addShop("clerk_a", "user_a", { isActive: false });
    session.clerkUserId = "clerk_a";
    expect((await call(SOME_ID)).status).toBe(403);
  });

  it("lapsed subscription → 402, and nothing is written", async () => {
    addShop("clerk_a", "user_a", { subscriptionStatus: "expired" });
    session.clerkUserId = "clerk_a";
    const reply = await call(SOME_ID);
    expect(reply.status).toBe(402);
    expect(reply.body.code).toBe("SUBSCRIPTION_REQUIRED");
    expect(db.imports).toEqual([]);
  });
});

describe("cross-tenant", () => {
  // Two pledges under one number for two customers, plus an item row that names none: one unplaced item (row 5).
  const LINES = [
    line({ Gross: "6000", Net: "5500" }),
    line({ Name: "Suresh Patel", Item: "Chain" }),
    line({ No: "A-102", Name: "Lata Kushwaha" }),
    line({ Name: "", Town: "", Address: "", Item: "Pendant" }),
  ];

  describe.each(ROUTES_WITH_ID)("%s", (_name, call) => {
    it("shop B gets 404 for shop A's import and nothing of shop A changes", async () => {
      addShop("clerk_a", "user_a");
      addShop("clerk_b", "user_b");
      session.clerkUserId = "clerk_a";
      const id = await staged(LINES, "ROW_PER_ITEM");
      const before = structuredClone(db);

      session.clerkUserId = "clerk_b";
      const reply = await call(id);
      expect(reply).toEqual({ status: 404, body: { error: "Not Found", code: "NOT_FOUND" } });
      expect(db).toEqual(before);
    });

    it("the same call by shop A itself is not a 404 (the route really reaches the import)", async () => {
      addShop("clerk_a", "user_a");
      session.clerkUserId = "clerk_a";
      const id = await staged(LINES, "ROW_PER_ITEM");
      expect((await call(id)).status).not.toBe(404);
    });
  });

  it("GET list shows a shop only its own imports, and nothing staged", async () => {
    addShop("clerk_a", "user_a");
    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_a";
    const idA = await staged(LINES, "ROW_PER_ITEM");
    session.clerkUserId = "clerk_b";
    const idB = await staged([line({ Name: "Zubeida Marker" })]);

    const listed = await api.list();
    expect(listed.status).toBe(200);
    expect((listed.body.imports as { id: string }[]).map((entry) => entry.id)).toEqual([idB]);
    expect(listed.body.total).toBe(1);
    session.clerkUserId = "clerk_a";
    expect((((await api.list()).body.imports as { id: string }[]).map((entry) => entry.id))).toEqual([idA]);
  });

  it("shop B cannot link a row to shop A's customer", async () => {
    addShop("clerk_a", "user_a");
    addShop("clerk_b", "user_b");
    db.customers.push({ id: "cust_a", userId: "user_a", name: "Ramesh Barde", region: "Khargone", deletedAt: null });
    session.clerkUserId = "clerk_b";
    const id = await staged([line()]);
    const reply = await api.answers(id, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust_a" } } });
    expect(reply).toMatchObject({ status: 400, body: { code: "UNKNOWN_CUSTOMER" } });
    // And shop A's customer is not even offered: the name match is per shop.
    expect((await api.read(id)).body.stage).toMatchObject({ openQuestions: [] });
  });

  it("an id that is not a uuid is a 404, not a database error", async () => {
    addShop("clerk_a", "user_a");
    session.clerkUserId = "clerk_a";
    expect((await api.read("x' OR 1=1 --")).status).toBe(404);
  });
});
