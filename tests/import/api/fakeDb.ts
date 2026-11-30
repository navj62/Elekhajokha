// An in-memory stand-in for the Prisma client, for the import route tests.
// It implements only what lib/import/review/store.ts and lib/import/auth.ts
// call, and it honours every `where` it is given, so a query that forgot its
// tenant scope would really return another shop's rows here. Transactions
// roll back on a throw, like the real ones.

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

export type FakeDb = {
  users: Row[];
  imports: Row[];
  importSources: Row[];
  importRows: Row[];
  importRowChanges: Row[];
  importedRecords: Row[];
  pledgeItemTypes: Row[];
  customers: Row[];
};

const DEFAULT_TYPES = ["Ring", "Necklace", "Bangles", "Chain", "Earrings", "Bracelet", "Anklet", "Pendant", "Bangle Set", "Other"];

function empty(): FakeDb {
  return {
    users: [],
    imports: [],
    importSources: [],
    importRows: [],
    importRowChanges: [],
    importedRecords: [],
    pledgeItemTypes: DEFAULT_TYPES.map((label, i) => ({ id: `type-${i}`, label, isDefault: true, userId: null })),
    customers: [],
  };
}

export const db: FakeDb = empty();

/** Test hooks. `beforeTransaction` runs once before the next transaction body, then clears itself. */
export const hooks: { beforeTransaction: (() => void) | null; transactions: number } = { beforeTransaction: null, transactions: 0 };

export function resetDb(): void {
  Object.assign(db, empty());
  hooks.beforeTransaction = null;
  hooks.transactions = 0;
}

const isNullMarker = (value: unknown) => value === Prisma.DbNull || value === Prisma.JsonNull;
const plain = (value: unknown): unknown => (isNullMarker(value) ? null : value === undefined ? null : structuredClone(value));

function compare(actual: unknown, condition: unknown): boolean {
  if (condition === null || typeof condition !== "object" || condition instanceof Date) {
    if (actual instanceof Date && condition instanceof Date) return actual.getTime() === condition.getTime();
    return (actual ?? null) === (condition ?? null);
  }
  const c = condition as Record<string, unknown>;
  if ("in" in c) return (c.in as unknown[]).includes(actual);
  if ("notIn" in c) return !(c.notIn as unknown[]).includes(actual);
  if ("not" in c) return !compare(actual, c.not);
  if ("gte" in c) return actual != null && (actual as number | Date) >= (c.gte as number | Date);
  if ("gt" in c) return actual != null && (actual as number | Date) > (c.gt as number | Date);
  throw new Error(`fakeDb: unsupported condition ${Object.keys(c).join(",")}`);
}

function matches(row: Row, where: Where | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === "OR") return (condition as Where[]).some((branch) => matches(row, branch));
    // Relation filter: rows under an import are scoped through the import's owner.
    if (key === "import") {
      const parent = db.imports.find((entry) => entry.id === row.importId);
      return parent !== undefined && matches(parent, condition as Where);
    }
    return compare(row[key], condition);
  });
}

function pick(row: Row, select: Record<string, boolean> | undefined): Row {
  if (!select) return structuredClone(row);
  return structuredClone(Object.fromEntries(Object.keys(select).map((key) => [key, row[key] ?? null])));
}

function applyData(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && !isNullMarker(value) && "increment" in (value as Row)) {
      row[key] = (row[key] as number) + ((value as { increment: number }).increment ?? 0);
    } else row[key] = plain(value);
  }
}

type Args = { where?: Where; select?: Record<string, boolean>; data?: Row | Row[]; orderBy?: Record<string, "asc" | "desc"> | Record<string, "asc" | "desc">[]; skip?: number; take?: number };

function table(rows: () => Row[], defaults: () => Row = () => ({})) {
  const ordered = (list: Row[], orderBy: Args["orderBy"]) => {
    if (!orderBy) return list;
    const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((entry) => Object.entries(entry)) as [string, "asc" | "desc"][];
    return [...list].sort((a, b) => {
      for (const [key, direction] of keys) {
        const x = a[key] as number | string | Date | null;
        const y = b[key] as number | string | Date | null;
        const order = x == null ? -1 : y == null ? 1 : x < y ? -1 : x > y ? 1 : 0;
        if (order !== 0) return direction === "asc" ? order : -order;
      }
      return 0;
    });
  };
  return {
    count: async ({ where }: Args = {}) => rows().filter((row) => matches(row, where)).length,
    findFirst: async ({ where, select, orderBy }: Args = {}) => {
      const found = ordered(rows().filter((row) => matches(row, where)), orderBy)[0];
      return found ? pick(found, select) : null;
    },
    findMany: async ({ where, select, orderBy, skip = 0, take }: Args = {}) =>
      ordered(rows().filter((row) => matches(row, where)), orderBy)
        .slice(skip, take === undefined ? undefined : skip + take)
        .map((row) => pick(row, select)),
    updateMany: async ({ where, data }: Args) => {
      const hit = rows().filter((row) => matches(row, where));
      for (const row of hit) applyData(row, data as Row);
      return { count: hit.length };
    },
    deleteMany: async ({ where }: Args = {}) => {
      const list = rows();
      const keep = list.filter((row) => !matches(row, where));
      const count = list.length - keep.length;
      list.splice(0, list.length, ...keep);
      return { count };
    },
    createMany: async ({ data }: Args) => {
      for (const entry of data as Row[]) {
        const row: Row = { id: randomUUID(), ...defaults() };
        applyData(row, entry);
        rows().push(row);
      }
      return { count: (data as Row[]).length };
    },
  };
}

const importDefaults = (): Row => ({
  status: "UPLOADED",
  mapping: null,
  fileAnswers: null,
  rowCount: 0,
  counts: null,
  error: null,
  committedAt: null,
  undoneAt: null,
  headerSignature: null,
  mappingSource: null,
  mappingConfirmedAt: null,
  aiCalledAt: null,
  staged: null,
  revision: 0,
  discardedAt: null,
  createdAt: new Date(),
  lastActivityAt: new Date(),
});

const client = {
  user: {
    findUnique: async ({ where }: { where: { clerkUserId: string } }) =>
      structuredClone(db.users.find((user) => user.clerkUserId === where.clerkUserId) ?? null),
  },
  import: {
    ...table(() => db.imports, importDefaults),
    create: async ({ data, select }: { data: Row; select?: Record<string, boolean> }) => {
      const { source, ...own } = data as Row & { source?: { create: Row } };
      const row: Row = { id: randomUUID(), ...importDefaults() };
      applyData(row, own);
      db.imports.push(row);
      if (source) {
        const child: Row = { importId: row.id, createdAt: new Date() };
        applyData(child, source.create);
        db.importSources.push(child);
      }
      return pick(row, select);
    },
  },
  importSource: table(() => db.importSources),
  importRow: table(() => db.importRows, () => ({ excluded: false, problemCount: 0 })),
  importRowChange: table(() => db.importRowChanges, () => ({ field: "", value: null })),
  importedRecord: {
    ...table(() => db.importedRecords, () => ({ createdAt: new Date() })),
    // Only the shape the list's undo check uses: by importId, the earliest createdAt.
    groupBy: async ({ by, where, _min }: { by: string[]; where?: Where; _min?: { createdAt?: boolean } }) => {
      if (by.length !== 1 || by[0] !== "importId" || !_min?.createdAt) throw new Error("fakeDb: unsupported groupBy");
      const groups = new Map<string, Date>();
      for (const row of db.importedRecords.filter((entry) => matches(entry, where))) {
        const at = row.createdAt as Date;
        const id = row.importId as string;
        const seen = groups.get(id);
        if (seen === undefined || at < seen) groups.set(id, at);
      }
      return [...groups].map(([importId, createdAt]) => ({ importId, _min: { createdAt } }));
    },
  },
  pledgeItemType: table(() => db.pledgeItemTypes),
  customer: table(() => db.customers),
  $queryRaw: async () => [],
  // The one raw write: the staged-row insert (importId, then the rows as one JSON text).
  $executeRaw: async (strings: TemplateStringsArray, importId: string, json: string) => {
    if (!strings.join("?").includes('INSERT INTO "import_rows"')) throw new Error("fakeDb: unexpected raw statement");
    const rows = JSON.parse(json) as Row[];
    for (const row of rows) {
      db.importRows.push({ id: randomUUID(), importId, excluded: false, createdAt: new Date(), updatedAt: new Date(), ...row });
    }
    return rows.length;
  },
  $transaction: async <T>(body: (tx: unknown) => Promise<T>): Promise<T> => {
    hooks.transactions += 1;
    const hook = hooks.beforeTransaction;
    hooks.beforeTransaction = null;
    hook?.();
    const before = structuredClone(db);
    try {
      return await body(client);
    } catch (err) {
      Object.assign(db, before);
      throw err;
    }
  },
};

export const fakePrisma = client;

const FAR = new Date("2099-01-01T00:00:00.000Z");

/** Adds a shop with an active subscription and returns its internal id. */
export function addShop(clerkUserId: string, id: string, over: Row = {}): string {
  db.users.push({
    clerkUserId,
    id,
    subscriptionStatus: "active",
    subscriptionEndDate: FAR,
    subscriptionCreatedAt: null,
    lastGraceExpiredAt: null,
    isActive: true,
    deletedAt: null,
    ...over,
  });
  return id;
}
