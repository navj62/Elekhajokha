// Every raw SQL statement of a commit chunk and of undo carries the shop's id
// (CLAUDE.md Invariant 1), as a parameter: a statement that touches a domain
// table must have a `"userId" = $n` / `"ownerId" = $n` whose value is this
// shop's id, and every list of "ids this import created" is read through the
// import's own row, also limited to the shop.
//
// No database: Prisma is replaced by a fake that records each raw statement
// and answers just enough for one chunk and one undo to run to the end.
// The same fake also answers a chunk on an import that is already committed.

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "user-scoping-1";
const IMPORT = "import-scoping-1";

const fake = vi.hoisted(() => ({ statements: [] as { text: string; values: unknown[] }[], status: "COMMITTING", counts: null as unknown }));

vi.mock("@/lib/prisma", async () => {
  const { Prisma: P } = await import("@prisma/client");
  const record = (args: unknown[]): { text: string; values: unknown[] } => {
    const [first, ...rest] = args;
    // A Prisma.Sql object ($queryRaw(query)), or a tagged template ($queryRaw`...`).
    const sql = Array.isArray(first) ? P.sql(first as readonly string[], ...rest) : (first as { text: string; values: unknown[] });
    const entry = { text: sql.text.replace(/\s+/g, " "), values: sql.values };
    fake.statements.push(entry);
    return entry;
  };
  const queryRaw = async (...args: unknown[]) => {
    const { text, values } = record(args);
    if (text.includes('FROM "imports"') && text.includes("FOR UPDATE")) return [{ status: fake.status }];
    // The next staged rows without a record: one pledge row, no customer-only rows.
    if (text.includes("NOT EXISTS")) return values.includes("PLEDGE") ? [{ id: "row-pledge" }] : [];
    if (text.includes("count(*)::int AS n")) return [{ n: 0 }];
    return [];
  };
  const executeRaw = async (...args: unknown[]) => {
    record(args);
    return 0;
  };
  const rows = {
    pledge: { id: "row-pledge", rowNumber: 2, customerRef: "ramesh barde", pledgeRef: "A-101", data: { values: { customerRef: "ramesh barde", pledgeRef: "A-101", pledgeDate: "2024-04-03", loanAmount: "5000.50", interestRate: "24", compoundingDuration: "YEARLY", status: "ACTIVE" } } },
    customer: { id: "row-customer", rowNumber: 2, customerRef: "ramesh barde", pledgeRef: null, data: { values: { customerRef: "ramesh barde", name: "Ramesh Barde", region: "Khargone", address: "Bus Stand" }, link: null } },
    item: { id: "row-item", rowNumber: 2, customerRef: "ramesh barde", pledgeRef: "A-101", data: { values: { itemType: "Ring", metalType: "GOLD", grossWeight: "4", netWeight: "3.5", purity: "91.6" } } },
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) => async (args?: { where?: { kind?: string } }) => {
          if (name === "import" && method === "findFirst") return { staged: null, counts: fake.counts };
          if (name === "importRow" && method === "findMany") {
            const kind = args?.where?.kind;
            return kind === "CUSTOMER" ? [rows.customer] : kind === "ITEM" ? [rows.item] : [rows.pledge];
          }
          if (name === "importRow" && method === "count") return 1;
          if (name === "pledgeItemType" && method === "findMany") return [{ id: "type-ring", label: "Ring" }];
          if (method === "findMany" || method === "groupBy") return [];
          if (method === "findFirst") return null;
          if (method === "count") return 0;
          return { count: 1 };
        },
      },
    );
  const tx = new Proxy({} as Record<string, unknown>, {
    get: (_target, key: string) => (key === "$queryRaw" ? queryRaw : key === "$executeRaw" ? executeRaw : model(key)),
  });
  return { prisma: { $transaction: async (run: (client: unknown) => unknown) => run(tx) } };
});

const store = await import("../../lib/import/commit/store");

const DOMAIN_TABLES = ['"pledges"', '"customers"', '"transactions"', '"pledge_audits"', '"pledge_items"', '"cash_entries"', '"inventory_items"'];

/** True when the statement has a `"userId" = $n` / `"ownerId" = $n` whose value is the shop's id. */
function carriesShop(statement: { text: string; values: unknown[] }): boolean {
  return [...statement.text.matchAll(/"(?:userId|ownerId)" = \$(\d+)/g)].some((match) => statement.values[Number(match[1]) - 1] === USER);
}

function domainStatements() {
  return fake.statements.filter((statement) => DOMAIN_TABLES.some((table) => statement.text.includes(table)));
}

beforeEach(() => {
  fake.statements.length = 0;
});

describe("raw SQL is limited to the shop", () => {
  it("a commit chunk: every statement on a domain table carries the shop's id", async () => {
    fake.status = "COMMITTING";
    await store.commitChunk(USER, IMPORT);
    const statements = domainStatements();
    // The chunk wrote a customer and a pledge: both fingerprint updates ran.
    expect(statements.filter((statement) => statement.text.includes('"fingerprint" ='))).toHaveLength(2);
    expect(statements.filter((statement) => !carriesShop(statement)).map((statement) => statement.text)).toEqual([]);
  });

  it("undo: every statement on a domain table carries the shop's id", async () => {
    fake.status = "COMMITTED";
    await store.undoImport(USER, IMPORT);
    const statements = domainStatements();
    // The lock, the seven checks and the three deletes.
    expect(statements.length).toBeGreaterThanOrEqual(10);
    expect(statements.filter((statement) => !carriesShop(statement)).map((statement) => statement.text)).toEqual([]);
  });

  it("undo: every list of created ids is read through this shop's import", async () => {
    fake.status = "COMMITTED";
    await store.undoImport(USER, IMPORT);
    let lists = 0;
    const unscoped: string[] = [];
    for (const statement of fake.statements) {
      const found = statement.text.match(/SELECT d\."entityId" FROM "imported_records" d[^)]*\)/g) ?? [];
      for (const list of found) {
        lists += 1;
        const shop = list.match(/JOIN "imports" i ON i\."id" = d\."importId" AND i\."userId" = \$(\d+)/);
        if (shop === null || statement.values[Number(shop[1]) - 1] !== USER) unscoped.push(list);
      }
    }
    expect(lists).toBeGreaterThan(0);
    expect(unscoped).toEqual([]);
  });

  it("the recorder sees parameters, not text: no shop id is ever written into the SQL", async () => {
    fake.status = "COMMITTED";
    await store.undoImport(USER, IMPORT);
    for (const statement of fake.statements) expect(statement.text).not.toContain(USER);
    expect(fake.statements.some((statement) => statement.values.includes(USER))).toBe(true);
  });
});

describe("a chunk on an import that is already committed", () => {
  it("answers done with the saved counts, and progress from them", async () => {
    fake.status = "COMMITTED";
    fake.counts = { customersCreated: 3, customersLinked: 1, pledges: 5, items: 6, itemTypesCreated: 1, rowsExcluded: 2 };
    expect(await store.commitChunk(USER, IMPORT)).toEqual({
      status: "COMMITTED",
      done: true,
      progress: { pledges: { done: 5, total: 5 }, customers: { done: 4, total: 4 } },
      counts: fake.counts,
    });
    // Nothing is written.
    expect(fake.statements.filter((statement) => /^\s*(INSERT|UPDATE|DELETE)/.test(statement.text))).toEqual([]);
  });
});
