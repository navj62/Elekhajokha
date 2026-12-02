// lib/import/review/store.ts
//
// Every database read and write of the import routes. Each query is scoped by
// the internal User.id that requireImportAccess() resolved: an import id from
// the URL is never trusted alone (`where: { id, userId }`), and rows under an
// import are reached only after that scoped lookup. Server-only.

import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ColumnMapping } from "../ai/mappingSchema";
import type { MergedRange, Table } from "../parse";
import type { StageContext } from "../stage";
import { normalizeNameKey } from "../targetSchema";
import type { ChangeOps } from "./changes";
import { ImportHttpError, conflict } from "./http";
import { DAILY_AI_LIMIT, DAILY_UPLOAD_LIMIT, istDayStart } from "./limits";
import {
  type ImportState,
  type ImportStatusName,
  type MappingSourceName,
  type StoredChange,
  type StoredRow,
  type StoredStaged,
  sourceMeta,
} from "./restage";

type Tx = Prisma.TransactionClient;
const json = (value: unknown) => value as Prisma.InputJsonValue;

/**
 * Limit of the transaction that replaces an import's staged result. A timeout
 * rolls everything back, so the previous staged result stays whole.
 */
export const STAGE_TX = { timeout: 15_000, maxWait: 5_000 } as const;

/** Statuses in which an import can still be worked on (and discarded). */
export const OPEN_STATUSES: ImportStatusName[] = ["UPLOADED", "MAPPED", "IN_REVIEW"];

/** Rows per insert statement (a 2,000-row sheet stages about 5,500 rows, about 2 MB of JSON). */
const ROW_CHUNK = 6000;

/**
 * The shop's import lock: serializes the daily-limit checks, and the start,
 * resume and undo of a commit. FOR NO KEY UPDATE, not FOR UPDATE: it makes the
 * import paths wait for each other all the same, but not the foreign key of
 * every cash entry, pledge item type and customer. A release, sale, payment or
 * new pledge locks a pledge or customer first and reaches the users row after
 * (through its cash entry); undo takes them in the other order, and under
 * FOR UPDATE the two would deadlock. Import code only.
 */
export async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "users" WHERE id = ${userId} FOR NO KEY UPDATE`;
}

// ─── Upload ──────────────────────────────────────────────────────────────────

export async function createImport(
  userId: string,
  file: { fileName: string; fileSize: number; sheetName: string; headerSignature: string },
  table: Table,
  merges: MergedRange[],
  now = new Date(),
): Promise<{ id: string }> {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const today = await tx.import.count({ where: { userId, createdAt: { gte: istDayStart(now) } } });
    if (today >= DAILY_UPLOAD_LIMIT) {
      throw new ImportHttpError(429, "UPLOAD_LIMIT", "Today's upload limit is reached. Try again tomorrow.", { limit: DAILY_UPLOAD_LIMIT });
    }
    const staged: StoredStaged = { source: sourceMeta(table), stage: null };
    return tx.import.create({
      data: {
        userId,
        fileName: file.fileName,
        fileSize: file.fileSize,
        sheetName: file.sheetName,
        headerSignature: file.headerSignature,
        rowCount: table.rows.length,
        staged: json(staged),
        source: { create: { table: json(table), merges: json(merges) } },
      },
      select: { id: true },
    });
  }, STAGE_TX);
}

// ─── Reads ───────────────────────────────────────────────────────────────────

const IMPORT_FIELDS = {
  id: true,
  userId: true,
  status: true,
  revision: true,
  fileName: true,
  fileSize: true,
  sheetName: true,
  rowCount: true,
  mapping: true,
  mappingSource: true,
  mappingConfirmedAt: true,
  aiCalledAt: true,
  headerSignature: true,
  fileAnswers: true,
  staged: true,
  createdAt: true,
  lastActivityAt: true,
  // Phase 5: the stored failure message, the commit's counts and its time, for the screens.
  error: true,
  counts: true,
  committedAt: true,
} as const;

/** The import without its parsed sheet. Null when it is not this shop's, or was discarded. */
export async function loadImport(userId: string, importId: string) {
  const found = await prisma.import.findFirst({ where: { id: importId, userId }, select: IMPORT_FIELDS });
  return found === null || found.status === "DISCARDED" ? null : found;
}

export type LoadedImport = NonNullable<Awaited<ReturnType<typeof loadImport>>>;

/** The import with its parsed sheet and row changes: what a staging run needs. */
export async function loadState(userId: string, importId: string): Promise<ImportState | null> {
  const found = await loadImport(userId, importId);
  if (!found) return null;
  const [source, changes] = await Promise.all([
    prisma.importSource.findFirst({ where: { importId, import: { userId } }, select: { table: true, merges: true } }),
    prisma.importRowChange.findMany({
      where: { importId, import: { userId } },
      select: { rowNumber: true, kind: true, field: true, value: true },
    }),
  ]);
  if (!source) return null;
  return {
    id: found.id,
    userId,
    status: found.status,
    revision: found.revision,
    mapping: (found.mapping as ColumnMapping | null) ?? null,
    mappingConfirmed: found.mappingConfirmedAt !== null,
    mappingSource: found.mappingSource,
    answers: (found.fileAnswers as Record<string, unknown> | null) ?? {},
    table: source.table as unknown as Table,
    merges: source.merges as unknown as MergedRange[],
    changes: changes as StoredChange[],
  };
}

/** The parsed sheet only (no row changes), for the mapping screen's sample values. Null when not this shop's. */
export async function loadSourceTable(userId: string, importId: string): Promise<Table | null> {
  const source = await prisma.importSource.findFirst({ where: { importId, import: { userId } }, select: { table: true } });
  return source ? (source.table as unknown as Table) : null;
}

/** The shop's live imports and the time each one wrote its first record: the inputs of `undoableImportIds`. */
export async function loadUndoInputs(userId: string) {
  const [imports, firsts] = await Promise.all([
    prisma.import.findMany({
      where: { userId, status: { notIn: ["UNDONE", "DISCARDED"] } },
      select: { id: true, status: true },
    }),
    prisma.importedRecord.groupBy({
      by: ["importId"],
      where: { import: { userId } },
      _min: { createdAt: true },
    }),
  ]);
  const firstRecordAt = new Map<string, Date>();
  for (const entry of firsts) if (entry._min.createdAt) firstRecordAt.set(entry.importId, entry._min.createdAt);
  return { imports, firstRecordAt };
}

/** What staging needs from the shop's own data: its item types and its customers that are not deleted. */
export async function loadContext(userId: string): Promise<StageContext> {
  const [itemTypes, customers] = await Promise.all([
    // Standard types first, then the oldest: when the shop's list writes a name twice, the
    // same one is used every time (indexCatalogue), here and in the commit.
    prisma.pledgeItemType.findMany({
      where: { OR: [{ isDefault: true }, { userId }] },
      select: { id: true, label: true, isDefault: true },
      orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.customer.findMany({ where: { userId, deletedAt: null }, select: { id: true, name: true, region: true } }),
  ]);
  return {
    itemTypes,
    existingCustomers: customers.map((customer) => ({
      id: customer.id,
      nameKey: normalizeNameKey(customer.name),
      region: customer.region,
    })),
  };
}

/** One page of staged rows of a kind; pledges come with their items. */
export async function loadRows(
  userId: string,
  importId: string,
  kind: "CUSTOMER" | "PLEDGE" | "UNPLACED_ITEM",
  page: number,
  pageSize: number,
  problemsOnly: boolean,
) {
  const where = { importId, import: { userId }, kind, ...(problemsOnly ? { problemCount: { gt: 0 } } : {}) };
  const select = { rowNumber: true, kind: true, customerRef: true, pledgeRef: true, data: true, raw: true, issues: true, problemCount: true };
  const [total, rows] = await Promise.all([
    prisma.importRow.count({ where }),
    prisma.importRow.findMany({ where, select, orderBy: { rowNumber: "asc" }, skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  if (kind !== "PLEDGE" || rows.length === 0) return { total, rows: rows.map((row) => ({ ...row, items: undefined })) };
  const refs = rows.map((row) => row.pledgeRef).filter((ref): ref is string => ref !== null);
  const items = await prisma.importRow.findMany({
    where: { importId, import: { userId }, kind: "ITEM", pledgeRef: { in: refs } },
    select,
    orderBy: { rowNumber: "asc" },
  });
  return { total, rows: rows.map((row) => ({ ...row, items: items.filter((item) => item.pledgeRef === row.pledgeRef) })) };
}

// ─── List ────────────────────────────────────────────────────────────────────

/** One page of the shop's imports, newest first. Discarded imports are not listed. */
export async function listImports(userId: string, page: number, pageSize: number) {
  const where = { userId, status: { not: "DISCARDED" as const } };
  const [total, rows] = await Promise.all([
    prisma.import.count({ where }),
    prisma.import.findMany({
      where,
      select: { id: true, status: true, fileName: true, createdAt: true, lastActivityAt: true, staged: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { total, rows };
}

// ─── Mapping ─────────────────────────────────────────────────────────────────

/** The shop's most recently confirmed mapping for a file with the same header row. */
export async function findCachedMapping(userId: string, importId: string, headerSignature: string): Promise<ColumnMapping | null> {
  const found = await prisma.import.findFirst({
    where: { userId, headerSignature, id: { not: importId }, mappingConfirmedAt: { not: null }, status: { not: "DISCARDED" } },
    orderBy: { mappingConfirmedAt: "desc" },
    select: { mapping: true },
  });
  return (found?.mapping as ColumnMapping | null | undefined) ?? null;
}

/**
 * Reserves this import's one AI call inside the shop's daily limit. False
 * when the limit is reached or the import already used its call.
 */
export async function reserveAiCall(userId: string, importId: string, now = new Date()): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    const today = await tx.import.count({ where: { userId, aiCalledAt: { gte: istDayStart(now) } } });
    if (today >= DAILY_AI_LIMIT) return false;
    const taken = await tx.import.updateMany({ where: { id: importId, userId, aiCalledAt: null }, data: { aiCalledAt: now } });
    return taken.count === 1;
  });
}

/** Stores the proposed mapping (null = start from an empty mapping) and how it was obtained. */
export async function saveProposal(
  userId: string,
  importId: string,
  mapping: ColumnMapping | null,
  source: MappingSourceName,
  now = new Date(),
): Promise<boolean> {
  const saved = await prisma.import.updateMany({
    where: { id: importId, userId, status: { in: ["UPLOADED", "MAPPED"] } },
    data: { mapping: mapping === null ? Prisma.DbNull : json(mapping), mappingSource: source, status: "MAPPED", lastActivityAt: now },
  });
  return saved.count === 1;
}

// ─── Staging ─────────────────────────────────────────────────────────────────

export type StageSave = {
  /** The revision the staging run was computed from. */
  revision: number;
  staged: StoredStaged;
  rows: StoredRow[];
  ops?: ChangeOps;
  answers?: Record<string, unknown>;
  /** Set when the owner confirmed a mapping. */
  mapping?: { value: ColumnMapping; source: MappingSourceName };
};

/**
 * Replaces the staged result of an import in one transaction: compare-and-set
 * on the revision (a concurrent change makes this one a 409, never a silent
 * overwrite), the row changes, every staged row, and the summary. Nothing of
 * the previous run survives, so no stale issue or check is ever stored.
 * Returns the new revision.
 */
export async function saveStage(userId: string, importId: string, save: StageSave, now = new Date()): Promise<number> {
  return prisma.$transaction((tx) => writeStage(tx, userId, importId, save, { from: OPEN_STATUSES, to: "IN_REVIEW" }, now), STAGE_TX);
}

/**
 * The body of saveStage, inside a transaction the caller owns. `status.from`
 * are the statuses the import may be in; `status.to` is the one it gets. The
 * start of a commit uses it to re-stage and switch IN_REVIEW → COMMITTING in
 * one step (lib/import/commit/store.ts).
 */
export async function writeStage(
  tx: Tx,
  userId: string,
  importId: string,
  save: StageSave,
  status: { from: ImportStatusName[]; to: ImportStatusName },
  now: Date,
): Promise<number> {
  const claimed = await tx.import.updateMany({
    where: { id: importId, userId, revision: save.revision, status: { in: status.from } },
    data: {
      revision: { increment: 1 },
      status: status.to,
      staged: json(save.staged),
      lastActivityAt: now,
      ...(save.answers === undefined ? {} : { fileAnswers: json(save.answers) }),
      ...(save.mapping === undefined
        ? {}
        : { mapping: json(save.mapping.value), mappingSource: save.mapping.source, mappingConfirmedAt: now }),
    },
  });
  if (claimed.count !== 1) throw conflict("CONFLICT");

  if (save.ops) {
    const gone = [...save.ops.remove, ...save.ops.put.map(({ rowNumber, kind, field }) => ({ rowNumber, kind, field }))];
    if (gone.length > 0) {
      await tx.importRowChange.deleteMany({
        where: {
          importId,
          OR: gone.map(({ rowNumber, kind, field }) => ({ rowNumber, kind, ...(field === undefined ? {} : { field }) })),
        },
      });
    }
    if (save.ops.put.length > 0) {
      await tx.importRowChange.createMany({
        data: save.ops.put.map((change) => ({
          importId,
          rowNumber: change.rowNumber,
          kind: change.kind,
          field: change.field,
          value: change.value === null || change.value === undefined ? Prisma.JsonNull : json(change.value),
        })),
      });
    }
  }

  await tx.importRow.deleteMany({ where: { importId } });
  // One parameterized statement per chunk of rows instead of one createMany per 1,000: measured ~3x
  // faster for 5,500 rows (docs/import-notes.md). The values travel as one JSON parameter, never as SQL text.
  for (let at = 0; at < save.rows.length; at += ROW_CHUNK) {
    const chunk = JSON.stringify(
      save.rows.slice(at, at + ROW_CHUNK).map((row) => ({
        rowNumber: row.rowNumber,
        kind: row.kind,
        customerRef: row.customerRef,
        pledgeRef: row.pledgeRef,
        data: row.data,
        raw: row.raw,
        issues: row.issues,
        problemCount: row.problemCount,
      })),
    );
    await tx.$executeRaw`
      INSERT INTO "import_rows"
        ("id", "importId", "rowNumber", "kind", "customerRef", "pledgeRef", "data", "raw", "issues", "problemCount", "excluded", "createdAt", "updatedAt")
      SELECT gen_random_uuid()::text, ${importId}, r."rowNumber", r."kind"::"ImportRowKind", r."customerRef", r."pledgeRef",
             r."data", r."raw", r."issues", r."problemCount", false, now(), now()
      FROM jsonb_to_recordset(${chunk}::jsonb) AS r(
        "rowNumber" int, "kind" text, "customerRef" text, "pledgeRef" text,
        "data" jsonb, "raw" jsonb, "issues" jsonb, "problemCount" int)`;
  }
  return save.revision + 1;
}

// ─── Discard ─────────────────────────────────────────────────────────────────

/**
 * Discards an uncommitted import: everything that holds file contents is
 * deleted or cleared, and an empty DISCARDED record stays so the import still
 * counts toward the daily upload limit. "not_found" / "not_open" otherwise.
 */
export async function discardImport(userId: string, importId: string, now = new Date()): Promise<"ok" | "not_found" | "not_open"> {
  return prisma.$transaction(async (tx) => {
    const done = await tx.import.updateMany({
      where: { id: importId, userId, status: { in: OPEN_STATUSES } },
      data: {
        status: "DISCARDED",
        discardedAt: now,
        lastActivityAt: now,
        revision: { increment: 1 },
        fileName: "",
        sheetName: null,
        headerSignature: null,
        mapping: Prisma.DbNull,
        mappingConfirmedAt: null,
        fileAnswers: Prisma.DbNull,
        staged: Prisma.DbNull,
        counts: Prisma.DbNull,
      },
    });
    if (done.count !== 1) {
      const found = await tx.import.findFirst({ where: { id: importId, userId }, select: { status: true } });
      return found === null || found.status === "DISCARDED" ? "not_found" : "not_open";
    }
    await tx.importRow.deleteMany({ where: { importId } });
    await tx.importRowChange.deleteMany({ where: { importId } });
    await tx.importSource.deleteMany({ where: { importId } });
    return "ok";
  }, STAGE_TX);
}
