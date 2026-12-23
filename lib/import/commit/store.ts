// lib/import/commit/store.ts
//
// Every database read and write of the commit and undo routes. As in
// lib/import/review/store.ts, each query is scoped by the internal User.id
// that requireImportAccess() resolved; an import id is never trusted alone.
//
// Commit runs as several short transactions driven by the browser (functions
// get 60 s). What a chunk created is recorded in ImportedRecord in the same
// transaction, and a row that already has its record is skipped: a repeated,
// overlapping or resumed chunk can never create anything twice.
//
// Writes no CashEntry and no Transaction: imported loans were paid out in the
// past (docs/import-feature.md §3). Server-only.

import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CATALOGUE_ORDER } from "../catalogueOrder";
import { ImportHttpError, conflict, notFound } from "../review/http";
import type { ImportStatusName, StoredRowData, StoredStaged } from "../review/restage";
import { STAGE_TX, type StageSave, lockUser, writeStage } from "../review/store";
import { indexCatalogue, labelKey } from "../stage/itemType";
import { CommitDataError, type CustomerWrite, type PledgeWrite, buildCustomer, buildPledge } from "./build";
import { isDeadlock, retryOnDeadlock } from "./deadlock";
import { CUSTOMER_FINGERPRINT, PLEDGE_FINGERPRINT, PLEDGE_MATCHES_AUDIT } from "./fingerprintSql";
import { strippedStaged, undoneStaged } from "./strippedStaged";

type Tx = Prisma.TransactionClient;
const json = (value: unknown) => value as Prisma.InputJsonValue;

/** Import.staged as finish (strippedStaged) and undo (undoneStaged) leave it. */
const storedStaged = (kept: StoredStaged | null) => (kept === null ? Prisma.DbNull : json(kept));

/**
 * Pledges written by one chunk request. Measured on import-dev
 * (docs/import-notes.md): a chunk is a fixed number of statements whatever
 * its size, so this is bounded by statement size, not by round trips.
 */
export const PLEDGES_PER_CHUNK = 200;
/** Customers written by one chunk once no pledge is left (customers-only files). */
export const CUSTOMERS_PER_CHUNK = 500;

/** A chunk or an undo: well inside the routes' maxDuration of 60 s. */
export const COMMIT_TX = { timeout: 30_000, maxWait: 5_000 } as const;

/**
 * How long from the start of a retry loop to allow another attempt. A retry
 * only starts if the wall clock has not yet passed this deadline from `now`.
 * Computed as: route maxDuration (60 s) − one full attempt (timeout + maxWait) − 1 s overhead.
 */
const RETRY_BUDGET_MS = 60_000 - COMMIT_TX.timeout - COMMIT_TX.maxWait - 1_000;

export type CommitFailureCode = "LINKED_CUSTOMER_GONE" | "ITEM_TYPE_GONE" | "ROW_INVALID" | "TIMEOUT" | "BUSY" | "UNEXPECTED";

/**
 * Why a chunk stopped. Its message is the code only, so a log of it never
 * carries a value. `detail` is for the owner's message only: `itemTypes` names
 * the missing catalogue labels (owner decision: it is the shop's own catalogue
 * text, shown only in Import.error, never logged or put in a reply), `row` is
 * the file row of a customer that is gone (never the name).
 */
export class CommitFailure extends Error {
  constructor(
    readonly code: CommitFailureCode,
    readonly detail: { itemTypes?: readonly string[]; row?: number } = {},
  ) {
    super(code);
    this.name = "CommitFailure";
  }
}

/** The fixed text stored in Import.error and shown to the owner. */
export const FAILURE_MESSAGE: Record<CommitFailureCode, string> = {
  LINKED_CUSTOMER_GONE: "A customer this import links to was deleted. Undo this import, then import the file again.",
  ITEM_TYPE_GONE: "An item type this import uses was deleted. Re-create this item type, or undo the import.",
  ROW_INVALID: "A row could not be imported. Undo the import, or try again.",
  TIMEOUT: "The import took too long and stopped. Nothing was lost. Resume to continue.",
  BUSY: "Other changes were being saved at the same time, so the import stopped. Nothing was lost. Resume to continue.",
  UNEXPECTED: "The import stopped. Nothing was lost. Resume to continue.",
};

export type CommitProgress = {
  pledges: { done: number; total: number };
  customers: { done: number; total: number };
};

export type CommitCounts = {
  customersCreated: number;
  customersLinked: number;
  pledges: number;
  items: number;
  itemTypesCreated: number;
  rowsExcluded: number;
};

export type ChunkResult = { status: "COMMITTING" | "COMMITTED"; done: boolean; progress: CommitProgress; counts?: CommitCounts };

/** An import of this shop, with what the commit routes decide on. Null when it is not this shop's, or was discarded. */
export async function loadCommitImport(userId: string, importId: string) {
  const found = await prisma.import.findFirst({
    where: { id: importId, userId },
    select: { id: true, status: true, counts: true, error: true, committedAt: true, undoneAt: true },
  });
  return found === null || found.status === "DISCARDED" ? null : found;
}

/** Whether another import of the shop has the given status. Only meaningful under lockUser. */
async function otherImport(tx: Tx, userId: string, importId: string, status: "COMMITTING" | "FAILED"): Promise<boolean> {
  return (await tx.import.count({ where: { userId, status, id: { not: importId } } })) > 0;
}

/** How many imports of the shop were undone so far: a start compares it before its re-stage and under the lock. */
export async function undoneCount(userId: string, tx: Tx = prisma): Promise<number> {
  return tx.import.count({ where: { userId, status: "UNDONE" } });
}

// ─── Start ───────────────────────────────────────────────────────────────────

/**
 * Stores the fresh staging result and switches IN_REVIEW → COMMITTING in one
 * transaction. The shop's User row is locked first, so two starts are
 * serialized and only one import per shop can be committing. The compare-and-
 * set on the revision makes a second start of the same import a 409.
 *
 * A start is also refused while another import is FAILED (owner decision): so
 * imports write strictly one after the other, and a FAILED one is always the
 * newest and can always be undone.
 *
 * `undoneBefore` is undoneCount() from before the re-stage. An undo that
 * finished while this start waited for the lock may have removed a customer or
 * an item type the fresh result relies on: 409, and the next start stages anew.
 */
export async function startCommit(userId: string, importId: string, save: StageSave, undoneBefore: number, now = new Date()): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await otherImport(tx, userId, importId, "COMMITTING")) throw conflict("COMMIT_IN_PROGRESS");
    if (await otherImport(tx, userId, importId, "FAILED")) {
      throw new ImportHttpError(409, "OTHER_IMPORT_FAILED", "Another import stopped part-way. Resume or undo it first.");
    }
    if ((await undoneCount(userId, tx)) !== undoneBefore) throw conflict("CONFLICT");
    return writeStage(tx, userId, importId, save, { from: ["IN_REVIEW"], to: "COMMITTING" }, now);
  }, STAGE_TX);
}

// ─── Resume / fail ───────────────────────────────────────────────────────────

/** FAILED → COMMITTING, under the same one-commit-per-shop rule as a start. */
export async function resumeCommit(userId: string, importId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockUser(tx, userId);
    if (await otherImport(tx, userId, importId, "COMMITTING")) throw conflict("COMMIT_IN_PROGRESS");
    const resumed = await tx.import.updateMany({
      where: { id: importId, userId, status: "FAILED" },
      data: { status: "COMMITTING", error: null, lastActivityAt: now },
    });
    if (resumed.count !== 1) throw conflict("NOT_FAILED");
  }, STAGE_TX);
}

/** COMMITTING → FAILED with the owner's message (failureMessageOf). A no-op when the import is in any other state. */
export async function failCommit(userId: string, importId: string, message: string, now = new Date()): Promise<void> {
  await prisma.import.updateMany({
    where: { id: importId, userId, status: "COMMITTING" },
    data: { status: "FAILED", error: message, lastActivityAt: now },
  });
}

// ─── Chunk ───────────────────────────────────────────────────────────────────

type StagedRow = { id: string; rowNumber: number; customerRef: string | null; pledgeRef: string | null; data: Prisma.JsonValue };
const ROW_SELECT = { id: true, rowNumber: true, customerRef: true, pledgeRef: true, data: true } as const;

const dataOf = (row: StagedRow): StoredRowData => row.data as unknown as StoredRowData;
const typeRowId = (label: string) => `type:${label}`;

/** Locks the import row and returns its status: chunks, undo and a second click are serialized on it. */
async function lockImport(tx: Tx, userId: string, importId: string): Promise<ImportStatusName | null> {
  const rows = await tx.$queryRaw<{ status: ImportStatusName }[]>`
    SELECT status::text AS status FROM "imports" WHERE id = ${importId} AND "userId" = ${userId} FOR UPDATE`;
  const status = rows[0]?.status;
  return status === undefined || status === "DISCARDED" ? null : status;
}

/** Ids of the next staged rows of a kind that have no ImportedRecord yet, in sheet order. */
async function nextUnrecorded(tx: Tx, importId: string, kind: "PLEDGE" | "CUSTOMER", limit: number): Promise<string[]> {
  const entity = kind === "PLEDGE" ? "PLEDGE" : "CUSTOMER";
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM "import_rows" r
    WHERE r."importId" = ${importId} AND r.kind = ${kind}::"ImportRowKind"
      AND NOT EXISTS (
        SELECT 1 FROM "imported_records" d
        WHERE d."importId" = r."importId" AND d."importRowId" = r.id AND d."entityType" = ${entity}::"ImportEntityType")
    ORDER BY r."rowNumber", r.id
    LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

async function progressOf(tx: Tx, importId: string): Promise<CommitProgress> {
  const [pledgeRows, customerRows, pledgesDone, customersDone] = await Promise.all([
    tx.importRow.count({ where: { importId, kind: "PLEDGE" } }),
    tx.importRow.count({ where: { importId, kind: "CUSTOMER" } }),
    tx.importedRecord.count({ where: { importId, entityType: "PLEDGE" } }),
    tx.importedRecord.count({ where: { importId, entityType: "CUSTOMER" } }),
  ]);
  return { pledges: { done: pledgesDone, total: pledgeRows }, customers: { done: customersDone, total: customerRows } };
}

/** The shop's item types, standard first, then oldest: the order indexCatalogue picks from, as in staging. */
function catalogueOf(tx: Tx, userId: string) {
  return tx.pledgeItemType.findMany({
    where: { OR: [{ isDefault: true }, { userId }] },
    select: { id: true, label: true, isDefault: true },
    orderBy: [...CATALOGUE_ORDER],
  });
}

/**
 * The approved new item types, created once (find-or-create by labelKey, for
 * this shop, in the chunk's transaction under the import lock). A label that
 * meanwhile exists in the shop's catalogue (compared with labelKey, as staging
 * does) is recorded as LINKED and not created again; undo then leaves it
 * alone. A label the app writes in the same instant does not fail the chunk:
 * the insert skips it (the unique index on the shop and label) and it is read
 * back and linked.
 */
async function ensureItemTypes(tx: Tx, userId: string, importId: string, labels: readonly string[], now: Date): Promise<void> {
  if (labels.length === 0) return;
  const recorded = await tx.importedRecord.findMany({ where: { importId, entityType: "ITEM_TYPE" }, select: { id: true, importRowId: true, entityId: true } });
  const have = new Set(recorded.map((record) => record.importRowId));
  const missing = [...new Set(labels)].filter((label) => !have.has(typeRowId(label)));

  const catalogue = await catalogueOf(tx, userId);
  const index = indexCatalogue(catalogue);
  const idOf = (label: string): string | undefined => index.byKey.get(labelKey(label))?.id;

  // A recorded type the owner deleted since (owner decision): if the owner has re-created the
  // label, the record now points at that type as LINKED, so undo leaves it alone. If not, nothing
  // is re-created; a pledge that needs the label stops the chunk, naming it (writePledges).
  const alive = new Set(catalogue.map((type) => type.id));
  for (const record of recorded) {
    if (alive.has(record.entityId)) continue;
    const again = idOf(record.importRowId.slice("type:".length));
    if (again !== undefined) await tx.importedRecord.update({ where: { id: record.id }, data: { entityId: again, action: "LINKED" } });
  }
  if (missing.length === 0) return;

  const created = new Map<string, string>();
  const linked = new Map<string, string>();
  const fresh: { id: string; label: string }[] = [];
  for (const label of missing) {
    const existing = idOf(label);
    if (existing !== undefined) linked.set(labelKey(label), existing);
    else if (!fresh.some((type) => labelKey(type.label) === labelKey(label))) fresh.push({ id: randomUUID(), label });
  }
  if (fresh.length > 0) {
    // One statement; the rows travel as one JSON parameter, never as SQL text.
    const inserted = await tx.$queryRaw<{ id: string; label: string }[]>`
      INSERT INTO "pledge_item_types" ("id", "label", "isDefault", "userId")
      SELECT r."id", r."label", false, ${userId}
      FROM jsonb_to_recordset(${JSON.stringify(fresh)}::jsonb) AS r("id" text, "label" text)
      ON CONFLICT ("userId", "label") DO NOTHING
      RETURNING "id", "label"`;
    for (const type of inserted) created.set(labelKey(type.label), type.id);
    if (inserted.length < fresh.length) {
      const again = indexCatalogue(await catalogueOf(tx, userId));
      for (const type of fresh) {
        const key = labelKey(type.label);
        const id = again.byKey.get(key)?.id;
        if (!created.has(key) && id !== undefined) linked.set(key, id);
      }
    }
  }

  const records: Prisma.ImportedRecordCreateManyInput[] = missing.map((label) => {
    const key = labelKey(label);
    const id = created.get(key) ?? linked.get(key);
    if (id === undefined) throw new CommitFailure("UNEXPECTED");
    return { importId, importRowId: typeRowId(label), entityType: "ITEM_TYPE", entityId: id, action: created.has(key) ? "CREATED" : "LINKED", createdAt: now };
  });
  await tx.importedRecord.createMany({ data: records });
}

/**
 * Makes sure every given staged customer has its real customer, and returns
 * staged row id → Customer.id. A customer that is linked, or that an earlier
 * chunk recorded, must still exist, belong to this shop and not be soft-deleted
 * (deletedAt); it is read and held until the chunk ends (FOR KEY SHARE, the lock
 * the new pledges' foreign key takes anyway), never written. The lock holds the
 * row against a DELETE only: an UPDATE that sets deletedAt is not blocked by it.
 * Nothing in the app writes Customer.deletedAt today.
 */
async function ensureCustomers(tx: Tx, userId: string, importId: string, rows: readonly StagedRow[], now: Date): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  if (rows.length === 0) return ids;
  const recorded = await tx.importedRecord.findMany({
    where: { importId, entityType: "CUSTOMER", importRowId: { in: rows.map((row) => row.id) } },
    select: { importRowId: true, entityId: true },
  });
  for (const record of recorded) ids.set(record.importRowId, record.entityId);

  const todo = rows.filter((row) => !ids.has(row.id));
  const linked = todo.flatMap((row) => {
    const customerId = dataOf(row).link?.customerId;
    return customerId === undefined ? [] : [{ row, customerId }];
  });
  const needed = new Map(linked.map(({ row, customerId }) => [row.id, customerId]));
  for (const [rowId, customerId] of ids) needed.set(rowId, customerId);
  if (needed.size > 0) {
    const alive = await tx.$queryRaw<{ id: string }[]>`
      SELECT c."id" FROM "customers" c
      WHERE c."id" IN (${Prisma.join([...new Set(needed.values())])}) AND c."userId" = ${userId} AND c."deletedAt" IS NULL
      ORDER BY c."id" COLLATE "C"
      FOR KEY SHARE OF c`;
    const found = new Set(alive.map((customer) => customer.id));
    const gone = rows.filter((row) => needed.has(row.id) && !found.has(needed.get(row.id) ?? "")).map((row) => row.rowNumber);
    if (gone.length > 0) throw new CommitFailure("LINKED_CUSTOMER_GONE", { row: Math.min(...gone) });
  }
  if (todo.length === 0) return ids;

  const created = todo.filter((row) => dataOf(row).link?.customerId === undefined);
  // A created customer is backdated to their earliest imported pledge (§3). "YYYY-MM-DD" sorts as text.
  const firstPledge = new Map<string, string>();
  const refs = created.map((row) => row.customerRef).filter((ref): ref is string => ref !== null);
  if (refs.length > 0) {
    const earliest = await tx.$queryRaw<{ customerRef: string; first: string | null }[]>`
      SELECT r."customerRef" AS "customerRef", min(r.data->'values'->>'pledgeDate') AS first
      FROM "import_rows" r
      WHERE r."importId" = ${importId} AND r.kind = 'PLEDGE'::"ImportRowKind" AND r."customerRef" IN (${Prisma.join(refs)})
      GROUP BY r."customerRef"`;
    for (const entry of earliest) if (entry.first !== null) firstPledge.set(entry.customerRef, entry.first);
  }

  const customers: Prisma.CustomerCreateManyInput[] = [];
  const records: Prisma.ImportedRecordCreateManyInput[] = linked.map(({ row, customerId }) => {
    ids.set(row.id, customerId);
    return { importId, importRowId: row.id, entityType: "CUSTOMER", entityId: customerId, action: "LINKED", createdAt: now };
  });
  for (const row of created) {
    const write: CustomerWrite = buildCustomer(dataOf(row).values);
    const id = randomUUID();
    const first = row.customerRef === null ? undefined : firstPledge.get(row.customerRef);
    customers.push({
      id,
      userId,
      viewToken: randomUUID(),
      name: write.name,
      region: write.region,
      address: write.address,
      mobile: write.mobile,
      gender: write.gender,
      aadharNo: write.aadharNo,
      remark: write.remark,
      idProofImg: write.idProofImg,
      customerImg: write.customerImg,
      ...(first === undefined ? {} : { createdAt: new Date(first) }),
    });
    records.push({
      importId,
      importRowId: row.id,
      entityType: "CUSTOMER",
      entityId: id,
      action: "CREATED",
      createdAt: now,
    });
    ids.set(row.id, id);
  }
  if (customers.length > 0) await tx.customer.createMany({ data: customers });
  if (records.length > 0) await tx.importedRecord.createMany({ data: records });
  if (customers.length > 0) {
    // The hash of what was just written, computed by the database (fingerprintSql.ts).
    await tx.$executeRaw`
      UPDATE "imported_records" d SET "fingerprint" = ${CUSTOMER_FINGERPRINT}
      FROM "customers" c
      WHERE d."importId" = ${importId} AND d."entityType" = 'CUSTOMER' AND d."action" = 'CREATED'
        AND d."fingerprint" IS NULL AND c."id" = d."entityId" AND c."userId" = ${userId}`;
  }
  return ids;
}

const pledgeKey = (row: { customerRef: string | null; pledgeRef: string | null }) => `${row.customerRef ?? ""}\u0000${row.pledgeRef ?? ""}`;

/** Item type labels, in sheet order, that pledges still to be written need and the catalogue no longer has. */
async function missingItemTypes(tx: Tx, importId: string, known: ReadonlySet<string>): Promise<string[]> {
  const rows = await tx.$queryRaw<{ label: string | null }[]>`
    SELECT i.data->'values'->>'itemType' AS label
    FROM "import_rows" p
    JOIN "import_rows" i ON i."importId" = p."importId" AND i.kind = 'ITEM'::"ImportRowKind"
      AND coalesce(i."pledgeRef", '') = coalesce(p."pledgeRef", '') AND coalesce(i."customerRef", '') = coalesce(p."customerRef", '')
    WHERE p."importId" = ${importId} AND p.kind = 'PLEDGE'::"ImportRowKind"
      AND NOT EXISTS (
        SELECT 1 FROM "imported_records" d
        WHERE d."importId" = p."importId" AND d."importRowId" = p.id AND d."entityType" = 'PLEDGE'::"ImportEntityType")
    GROUP BY 1
    ORDER BY min(i."rowNumber"), 1`;
  const missing = new Map<string, string>();
  for (const { label } of rows) {
    if (label !== null && !known.has(labelKey(label)) && !missing.has(labelKey(label))) missing.set(labelKey(label), label);
  }
  return [...missing.values()];
}

/** Creates the pledges of the given staged rows with their items, one IMPORTED audit each, and their records. */
async function writePledges(tx: Tx, userId: string, importId: string, pledgeRows: readonly StagedRow[], now: Date): Promise<void> {
  const customerRefs = [...new Set(pledgeRows.map((row) => row.customerRef).filter((ref): ref is string => ref !== null))];
  const pledgeRefs = [...new Set(pledgeRows.map((row) => row.pledgeRef).filter((ref): ref is string => ref !== null))];
  const [customerRows, itemRows, catalogue] = await Promise.all([
    tx.importRow.findMany({ where: { importId, kind: "CUSTOMER", customerRef: { in: customerRefs } }, select: ROW_SELECT }),
    tx.importRow.findMany({
      where: { importId, kind: "ITEM", pledgeRef: { in: pledgeRefs } },
      select: ROW_SELECT,
      orderBy: [{ rowNumber: "asc" }, { id: "asc" }],
    }),
    catalogueOf(tx, userId),
  ]);

  const customerIds = await ensureCustomers(tx, userId, importId, customerRows, now);
  const customerByRef = new Map(customerRows.map((row) => [row.customerRef, customerIds.get(row.id)]));
  const itemsOf = new Map<string, StagedRow[]>();
  for (const item of itemRows) {
    const list = itemsOf.get(pledgeKey(item)) ?? [];
    list.push(item);
    itemsOf.set(pledgeKey(item), list);
  }
  // The label as the catalogue writes it: the pledge route accepts only catalogue labels. A name the
  // catalogue writes twice gives the same type staging showed (indexCatalogue).
  const index = indexCatalogue(catalogue);
  const exact = new Set(catalogue.map((type) => type.label));
  const labelOf = (label: string): string | undefined => (exact.has(label) ? label : index.byKey.get(labelKey(label))?.label);
  // Every missing label of the rest of the import is named at once, so the owner re-creates them in one go.
  const gone = async () => new CommitFailure("ITEM_TYPE_GONE", { itemTypes: await missingItemTypes(tx, importId, new Set(index.byKey.keys())) });

  const pledges: Prisma.PledgeCreateManyInput[] = [];
  const items: Prisma.PledgeItemCreateManyInput[] = [];
  const audits: Prisma.PledgeAuditCreateManyInput[] = [];
  const records: Prisma.ImportedRecordCreateManyInput[] = [];
  for (const row of pledgeRows) {
    const customerId = customerByRef.get(row.customerRef);
    if (customerId === undefined) throw new CommitFailure("ROW_INVALID");
    const write: PledgeWrite = buildPledge(dataOf(row).values, (itemsOf.get(pledgeKey(row)) ?? []).map((item) => dataOf(item).values));
    const pledgeItems: typeof write.items = [];
    for (const item of write.items) {
      const itemType = labelOf(item.itemType);
      if (itemType === undefined) throw await gone();
      pledgeItems.push({ ...item, itemType });
    }
    const id = randomUUID();
    pledges.push({
      id,
      customerId,
      pledgeDate: write.pledgeDate,
      createdAt: write.createdAt,
      loanAmount: write.loanAmount,
      interestRate: write.interestRate,
      compoundingDuration: write.compoundingDuration,
      allowCompounding: write.allowCompounding,
      status: write.status,
      releaseDate: write.releaseDate,
      salePrice: write.salePrice,
      durationMonths: write.durationMonths,
      remark: write.remark,
      itemPhoto: write.itemPhoto,
      netWeightOfGold: write.netWeightOfGold,
      netWeightOfSilver: write.netWeightOfSilver,
      calculationVersion: write.calculationVersion,
    });
    for (const item of pledgeItems) {
      items.push({
        pledgeId: id,
        createdAt: item.createdAt,
        itemType: item.itemType,
        metalType: item.metalType,
        itemName: item.itemName,
        quantity: item.quantity,
        grossWeight: item.grossWeight,
        netWeight: item.netWeight,
        purity: item.purity,
        netWeightOfMetal: item.netWeightOfMetal,
      });
    }
    // The values the pledge was created with. No price, market value, LTV, interest or receivable: nothing was calculated.
    audits.push({
      pledgeId: id,
      action: "IMPORTED",
      principal: write.loanAmount,
      interestRate: write.interestRate,
      allowCompounding: write.allowCompounding,
      compoundingDuration: write.compoundingDuration,
      calculationVersion: write.calculationVersion,
      durationMonths: write.durationMonths,
      netWeightOfGold: write.netWeightOfGold,
      netWeightOfSilver: write.netWeightOfSilver,
      releaseDate: write.releaseDate,
      createdAt: now,
    });
    records.push({
      importId,
      importRowId: row.id,
      entityType: "PLEDGE",
      entityId: id,
      action: "CREATED",
      createdAt: now,
    });
  }
  await tx.pledge.createMany({ data: pledges });
  await tx.pledgeItem.createMany({ data: items });
  await tx.pledgeAudit.createMany({ data: audits });
  await tx.importedRecord.createMany({ data: records });
  // The hash of what was just written (pledge and items), computed by the database (fingerprintSql.ts).
  await tx.$executeRaw`
    UPDATE "imported_records" d SET "fingerprint" = ${PLEDGE_FINGERPRINT}
    FROM "pledges" p JOIN "customers" c ON c."id" = p."customerId"
    WHERE d."importId" = ${importId} AND d."entityType" = 'PLEDGE' AND d."action" = 'CREATED'
      AND d."fingerprint" IS NULL AND p."id" = d."entityId" AND c."userId" = ${userId}`;
}

/** Deletes everything that holds file contents. The import record, its mapping and its numbers stay. */
async function deleteStagedData(tx: Tx, importId: string): Promise<void> {
  await tx.importRow.deleteMany({ where: { importId } });
  await tx.importRowChange.deleteMany({ where: { importId } });
  await tx.importSource.deleteMany({ where: { importId } });
}

async function finish(tx: Tx, userId: string, importId: string, staged: StoredStaged | null, now: Date): Promise<CommitCounts> {
  const [records, items] = await Promise.all([
    tx.importedRecord.groupBy({ by: ["entityType", "action"], where: { importId }, _count: { _all: true } }),
    tx.importRow.count({ where: { importId, kind: "ITEM" } }),
  ]);
  const count = (entityType: string, action: string) =>
    records.find((entry) => entry.entityType === entityType && entry.action === action)?._count._all ?? 0;
  const counts: CommitCounts = {
    customersCreated: count("CUSTOMER", "CREATED"),
    customersLinked: count("CUSTOMER", "LINKED"),
    pledges: count("PLEDGE", "CREATED"),
    items,
    itemTypesCreated: count("ITEM_TYPE", "CREATED"),
    rowsExcluded: staged?.stage?.excludedRows ?? 0,
  };
  await deleteStagedData(tx, importId);
  await tx.import.updateMany({
    where: { id: importId, userId, status: "COMMITTING" },
    data: {
      status: "COMMITTED",
      committedAt: now,
      lastActivityAt: now,
      error: null,
      counts: json(counts),
      fileAnswers: Prisma.DbNull,
      // The numbers of the last staging run stay for the list; no file text does (strippedStaged).
      staged: storedStaged(strippedStaged(staged)),
    },
  });
  return counts;
}

async function committedReply(tx: Tx, userId: string, importId: string): Promise<ChunkResult> {
  const found = await tx.import.findFirst({ where: { id: importId, userId }, select: { counts: true } });
  const counts = (found?.counts ?? null) as CommitCounts | null;
  if (counts === null) return { status: "COMMITTED", done: true, progress: await progressOf(tx, importId) };
  const customers = counts.customersCreated + counts.customersLinked;
  return {
    status: "COMMITTED",
    done: true,
    progress: { pledges: { done: counts.pledges, total: counts.pledges }, customers: { done: customers, total: customers } },
    counts,
  };
}

/**
 * One chunk: the next `size.pledges` pledges with their customers, or, when
 * no pledge is left, the next customers that have none. When nothing is left
 * the import is finished in the same transaction. A chunk that Postgres
 * cancels because of a deadlock has written nothing and is run again.
 */
export async function commitChunk(
  userId: string,
  importId: string,
  size: { pledges: number; customers: number } = { pledges: PLEDGES_PER_CHUNK, customers: CUSTOMERS_PER_CHUNK },
  now = new Date(),
): Promise<ChunkResult> {
  return retryOnDeadlock(() => commitChunkOnce(userId, importId, size, now), Date.now() + RETRY_BUDGET_MS);
}

async function commitChunkOnce(userId: string, importId: string, size: { pledges: number; customers: number }, now: Date): Promise<ChunkResult> {
  return prisma.$transaction(async (tx) => {
    const status = await lockImport(tx, userId, importId);
    if (status === null) throw notFound();
    // A repeated or late chunk (a second click, another tab) gets the same answer as the last one.
    // The staged rows are gone by now, so progress comes from the saved counts.
    if (status === "COMMITTED") return committedReply(tx, userId, importId);
    if (status !== "COMMITTING") throw conflict("NOT_COMMITTING");

    const found = await tx.import.findFirst({ where: { id: importId, userId }, select: { staged: true } });
    const staged = (found?.staged as StoredStaged | null | undefined) ?? null;
    await ensureItemTypes(tx, userId, importId, staged?.stage?.newItemTypes ?? [], now);

    const pledgeIds = await nextUnrecorded(tx, importId, "PLEDGE", size.pledges);
    if (pledgeIds.length > 0) {
      const rows = await tx.importRow.findMany({
        where: { importId, id: { in: pledgeIds } },
        select: ROW_SELECT,
        orderBy: [{ rowNumber: "asc" }, { id: "asc" }],
      });
      await writePledges(tx, userId, importId, rows, now);
    } else {
      const customerIds = await nextUnrecorded(tx, importId, "CUSTOMER", size.customers);
      if (customerIds.length > 0) {
        const rows = await tx.importRow.findMany({ where: { importId, id: { in: customerIds } }, select: ROW_SELECT });
        await ensureCustomers(tx, userId, importId, rows, now);
      }
    }

    const progress = await progressOf(tx, importId);
    if (progress.pledges.done < progress.pledges.total || progress.customers.done < progress.customers.total) {
      await tx.import.updateMany({ where: { id: importId, userId }, data: { lastActivityAt: now } });
      return { status: "COMMITTING" as const, done: false, progress };
    }
    const counts = await finish(tx, userId, importId, staged, now);
    return { status: "COMMITTED" as const, done: true, progress, counts };
  }, COMMIT_TX);
}

/** A thrown error as a failure code: only the code is ever stored or sent. */
export function failureCodeOf(err: unknown): CommitFailureCode {
  if (err instanceof CommitFailure) return err.code;
  if (err instanceof CommitDataError) return "ROW_INVALID";
  if (isDeadlock(err)) return "BUSY";
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "P2028") return "TIMEOUT";
  // A foreign key failed. Besides its own import, a chunk references customers it did not just write:
  // linked ones, and those earlier chunks of this import created. It checks and holds them first
  // (ensureCustomers), so this is the backstop for a customer removed in a way that got past that.
  if (code === "P2003") return "LINKED_CUSTOMER_GONE";
  return "UNEXPECTED";
}

const quotedList = (labels: readonly string[]): string => {
  const quoted = labels.map((label) => `"${label}"`);
  return quoted.length < 2 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
};

/** What Import.error says for a thrown error: the fixed message of its code, with the item types or the file row it names. */
export function failureMessageOf(err: unknown): string {
  const code = failureCodeOf(err);
  const itemTypes = err instanceof CommitFailure ? (err.detail.itemTypes ?? []) : [];
  if (code === "ITEM_TYPE_GONE" && itemTypes.length > 0) {
    return itemTypes.length === 1
      ? `The item type ${quotedList(itemTypes)} was deleted. Re-create this item type, or undo the import.`
      : `The item types ${quotedList(itemTypes)} were deleted. Re-create these item types, or undo the import.`;
  }
  if (code === "LINKED_CUSTOMER_GONE" && err instanceof CommitFailure && err.detail.row !== undefined) {
    return `A customer this import links to (file row ${err.detail.row}) was deleted. Undo this import, then import the file again.`;
  }
  return FAILURE_MESSAGE[code];
}

// ─── Undo ────────────────────────────────────────────────────────────────────

export type UndoReasonCode =
  | "HAS_PAYMENTS"
  | "HAS_CASH_ENTRIES"
  | "PLEDGE_CLOSED"
  | "HAS_INVENTORY"
  | "PLEDGE_CHANGED"
  | "CUSTOMER_CHANGED"
  | "CUSTOMER_HAS_OTHER_PLEDGES";

export type UndoReason = { code: UndoReasonCode; count: number; message: string };

const UNDO_MESSAGE: Record<UndoReasonCode, (count: number) => string> = {
  HAS_PAYMENTS: (n) => `${n} payment${n === 1 ? " has" : "s have"} been recorded on imported pledges.`,
  HAS_CASH_ENTRIES: (n) => `${n} cash book entr${n === 1 ? "y belongs" : "ies belong"} to imported pledges or customers.`,
  PLEDGE_CLOSED: (n) => `${n} imported pledge${n === 1 ? " has" : "s have"} been released or sold since the import.`,
  HAS_INVENTORY: (n) => `${n} imported pledge${n === 1 ? " is" : "s are"} now in inventory.`,
  PLEDGE_CHANGED: (n) => `${n} imported pledge${n === 1 ? " has" : "s have"} been changed since the import.`,
  CUSTOMER_CHANGED: (n) => `${n} imported customer${n === 1 ? " has" : "s have"} been changed since the import.`,
  CUSTOMER_HAS_OTHER_PLEDGES: (n) => `${n} pledge${n === 1 ? " has" : "s have"} been added to imported customers since the import.`,
};

export type UndoResult = { pledges: number; customers: number; itemTypes: number; itemTypesKept: number };

/** Entity ids this import created, as a subquery: read through the import's own row, limited to the shop. */
const createdIds = (userId: string, importId: string, entityType: "PLEDGE" | "CUSTOMER") => Prisma.sql`
  (SELECT d."entityId" FROM "imported_records" d JOIN "imports" i ON i."id" = d."importId" AND i."userId" = ${userId}
   WHERE d."importId" = ${importId} AND d."entityType" = ${entityType}::"ImportEntityType" AND d."action" = 'CREATED')`;

/**
 * Undo, all in one transaction. Removes what this import CREATED (never a
 * linked customer or a linked item type), and only when no owner action has
 * touched it since: a payment, a cash entry, a release or sale, an inventory
 * item, a changed value, or a new pledge on a created customer. Automatic
 * updates (the risk job's last* columns, alerts) are not looked at, and
 * neither is updatedAt. Pledges the owner already deleted are skipped: a
 * record whose pledge is gone simply matches nothing.
 *
 * Every check and every delete is one statement that works inside the
 * database from the import's records: nothing is downloaded, so the time does
 * not grow with what the import holds. Each statement carries the shop's id.
 * `trace` receives how long each step took (tests print it) and the open
 * transaction, and is awaited: a test can pause undo after a step to run
 * another request alongside it.
 *
 * Only the shop's latest import can be undone, and only while no other import
 * is COMMITTING or FAILED (owner decision): an older import may have created
 * the customers or item types a newer one uses. Both are checked under the
 * shop's import lock, which a commit start and a resume take as well, so
 * neither can happen while undo runs.
 *
 * Cancelled by Postgres because of a deadlock, it has removed nothing and is
 * run again (deadlock.ts), steps and trace included.
 */
export async function undoImport(
  userId: string,
  importId: string,
  now = new Date(),
  trace?: (step: string, ms: number, tx: Tx) => void | Promise<void>,
): Promise<UndoResult> {
  try {
    return await retryOnDeadlock(() => undoOnce(userId, importId, now, trace), Date.now() + RETRY_BUDGET_MS);
  } catch (err) {
    if (!isDeadlock(err)) throw err;
    throw new ImportHttpError(503, "UNDO_BUSY", "Other changes were being saved at the same time. Nothing was removed. Try the undo again.");
  }
}

async function undoOnce(
  userId: string,
  importId: string,
  now: Date,
  trace?: (step: string, ms: number, tx: Tx) => void | Promise<void>,
): Promise<UndoResult> {
  const pledgeIds = createdIds(userId, importId, "PLEDGE");
  const customerIds = createdIds(userId, importId, "CUSTOMER");
  return prisma.$transaction(async (tx) => {
    const timed = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
      const started = performance.now();
      const result = await run();
      await trace?.(step, performance.now() - started, tx);
      return result;
    };
    const count = async (step: string, query: Prisma.Sql): Promise<number> =>
      timed(step, async () => (await tx.$queryRaw<{ n: number }[]>(query))[0]?.n ?? 0);

    await lockUser(tx, userId);
    const status = await lockImport(tx, userId, importId);
    if (status === null) throw notFound();
    if (status !== "COMMITTED" && status !== "FAILED") throw conflict("NOT_UNDOABLE");
    if ((await otherImport(tx, userId, importId, "COMMITTING")) || (await otherImport(tx, userId, importId, "FAILED"))) {
      throw new ImportHttpError(409, "OTHER_IMPORT_IN_PROGRESS", "Another import of your shop is not finished. Finish or undo that import first.");
    }
    // Imports write one after the other, so the order of their first records is the order of their starts.
    // An import that wrote nothing has no record: this one then has nothing a newer import could use.
    const newer = await count(
      "newer imports",
      Prisma.sql`
        SELECT count(*)::int AS n FROM "imports" o
        WHERE o."userId" = ${userId} AND o."id" <> ${importId} AND o."status" NOT IN ('UNDONE', 'DISCARDED')
          AND (SELECT min(d."createdAt") FROM "imported_records" d WHERE d."importId" = o."id")
            > (SELECT min(d."createdAt") FROM "imported_records" d JOIN "imports" i ON i."id" = d."importId" AND i."userId" = ${userId}
               WHERE d."importId" = ${importId})`,
    );
    if (newer > 0) {
      throw new ImportHttpError(409, "NOT_LATEST_IMPORT", "Only the latest import can be undone. Undo the newer import first.");
    }

    // Lock the pledges that still exist, in id order: the lock the release, sale, payment and delete paths wait on.
    await count(
      "lock",
      Prisma.sql`
        SELECT count(*)::int AS n FROM (
          SELECT p."id" FROM "pledges" p
          JOIN "customers" c ON c."id" = p."customerId"
          WHERE p."id" IN ${pledgeIds} AND c."userId" = ${userId}
          ORDER BY p."id" COLLATE "C"
          FOR UPDATE OF p) locked`,
    );
    // Then the customers it created, also in id order, before any check. Deleting a customer
    // cascades to its pledges, so a pledge inserted after the checks would be lost with it.
    // This lock holds back what could add to or change them until undo ends: a new pledge or a
    // cash entry (their foreign key waits on it), a customer edit, pin or portal block. They then
    // get an error and write nothing (the customer is gone); or they wrote first, and undo, which
    // waits for them here before any check, is refused. Pledges first, then customers: the release,
    // sale and payment paths lock a pledge and then touch its customer through a foreign key.
    await count(
      "lock customers",
      Prisma.sql`
        SELECT count(*)::int AS n FROM (
          SELECT c."id" FROM "customers" c
          WHERE c."id" IN ${customerIds} AND c."userId" = ${userId}
          ORDER BY c."id" COLLATE "C"
          FOR UPDATE OF c) locked`,
    );

    const found: [UndoReasonCode, number][] = [
      [
        "HAS_PAYMENTS",
        await count(
          "payments",
          Prisma.sql`
            SELECT count(*)::int AS n FROM "transactions" t
            JOIN "pledges" p ON p."id" = t."pledgeId" JOIN "customers" c ON c."id" = p."customerId"
            WHERE c."userId" = ${userId} AND t."pledgeId" IN ${pledgeIds}`,
        ),
      ],
      [
        "HAS_CASH_ENTRIES",
        await count(
          "cash entries",
          Prisma.sql`
            SELECT count(*)::int AS n FROM "cash_entries" e
            WHERE e."userId" = ${userId} AND (e."pledgeId" IN ${pledgeIds} OR e."customerId" IN ${customerIds})`,
        ),
      ],
      [
        "PLEDGE_CLOSED",
        await count(
          "closures",
          Prisma.sql`
            SELECT count(DISTINCT a."pledgeId")::int AS n FROM "pledge_audits" a
            JOIN "pledges" p ON p."id" = a."pledgeId" JOIN "customers" c ON c."id" = p."customerId"
            WHERE c."userId" = ${userId} AND a."action" <> 'IMPORTED' AND a."pledgeId" IN ${pledgeIds}`,
        ),
      ],
      [
        "HAS_INVENTORY",
        await count(
          "inventory",
          Prisma.sql`SELECT count(*)::int AS n FROM "inventory_items" v WHERE v."ownerId" = ${userId} AND v."sourcePledgeId" IN ${pledgeIds}`,
        ),
      ],
      [
        // A pledge is unchanged when it still equals what the import wrote: its fingerprint, and its IMPORTED audit snapshot.
        "PLEDGE_CHANGED",
        await count(
          "pledge values",
          Prisma.sql`
            SELECT count(*)::int AS n FROM "pledges" p
            JOIN "customers" c ON c."id" = p."customerId"
            JOIN "imported_records" d ON d."entityId" = p."id" AND d."importId" = ${importId}
              AND d."entityType" = 'PLEDGE' AND d."action" = 'CREATED'
            WHERE c."userId" = ${userId}
              AND (d."fingerprint" IS DISTINCT FROM ${PLEDGE_FINGERPRINT} OR NOT ${PLEDGE_MATCHES_AUDIT})`,
        ),
      ],
      [
        "CUSTOMER_CHANGED",
        await count(
          "customer values",
          Prisma.sql`
            SELECT count(*)::int AS n FROM "customers" c
            JOIN "imported_records" d ON d."entityId" = c."id" AND d."importId" = ${importId}
              AND d."entityType" = 'CUSTOMER' AND d."action" = 'CREATED'
            WHERE c."userId" = ${userId} AND d."fingerprint" IS DISTINCT FROM ${CUSTOMER_FINGERPRINT}`,
        ),
      ],
      [
        // Every pledge of a created customer must be one this import created.
        "CUSTOMER_HAS_OTHER_PLEDGES",
        await count(
          "other pledges",
          Prisma.sql`
            SELECT count(*)::int AS n FROM "pledges" p
            JOIN "customers" c ON c."id" = p."customerId"
            WHERE c."userId" = ${userId} AND c."id" IN ${customerIds} AND p."id" NOT IN ${pledgeIds}`,
        ),
      ],
    ];
    const reasons: UndoReason[] = found.filter(([, n]) => n > 0).map(([code, n]) => ({ code, count: n, message: UNDO_MESSAGE[code](n) }));
    if (reasons.length > 0) {
      throw new ImportHttpError(409, "UNDO_BLOCKED", "This import can no longer be undone.", { reasons });
    }

    // Restrict FK: the import's own audit rows go before their pledges. Items and alerts cascade.
    await timed("delete audits", () =>
      tx.$executeRaw`
        DELETE FROM "pledge_audits" a
        USING "pledges" p, "customers" c
        WHERE a."pledgeId" = p."id" AND c."id" = p."customerId" AND c."userId" = ${userId}
          AND a."action" = 'IMPORTED' AND p."id" IN ${pledgeIds}`,
    );
    const removedPledges = await timed("delete pledges", () =>
      tx.$executeRaw`
        DELETE FROM "pledges" p
        USING "customers" c
        WHERE c."id" = p."customerId" AND c."userId" = ${userId} AND p."id" IN ${pledgeIds}`,
    );
    const removedCustomers = await timed("delete customers", () =>
      tx.$executeRaw`DELETE FROM "customers" c WHERE c."userId" = ${userId} AND c."id" IN ${customerIds}`,
    );

    // A created item type goes only if no pledge item or inventory item of the shop still uses its label.
    const typeRecords = await tx.importedRecord.findMany({ where: { importId, entityType: "ITEM_TYPE", action: "CREATED" }, select: { entityId: true } });
    const types = await tx.pledgeItemType.findMany({
      where: { id: { in: typeRecords.map((record) => record.entityId) }, userId, isDefault: false },
      select: { id: true, label: true },
    });
    // Labels are compared with labelKey, as staging and the commit do: an item written "nath set" keeps "Nath Set".
    // The shop's distinct labels are few, so they are read whole and compared here rather than in SQL.
    const inUse = new Set<string>();
    if (types.length > 0) {
      const used = await tx.$queryRaw<{ itemType: string }[]>`
        SELECT DISTINCT i."itemType" FROM "pledge_items" i
        JOIN "pledges" p ON p."id" = i."pledgeId" JOIN "customers" c ON c."id" = p."customerId"
        WHERE c."userId" = ${userId}`;
      // An inventory item that carries the label keeps the type as well (owner decision, Phase 6 follow-up).
      const usedInInventory = await tx.$queryRaw<{ itemType: string }[]>`
        SELECT DISTINCT v."itemType" FROM "inventory_items" v WHERE v."ownerId" = ${userId}`;
      for (const item of [...used, ...usedInInventory]) inUse.add(labelKey(item.itemType));
    }
    const free = types.filter((type) => !inUse.has(labelKey(type.label))).map((type) => type.id);
    const removedTypes = await tx.pledgeItemType.deleteMany({ where: { id: { in: free }, userId, isDefault: false } });

    // A FAILED import still holds its staged data, and its Import.staged still holds the file's item texts:
    // both go, as in finish. The new item types' names go too: those types were just removed or kept in use.
    await timed("finish", async () => {
      await deleteStagedData(tx, importId);
      const found = await tx.import.findFirst({ where: { id: importId, userId }, select: { staged: true } });
      await tx.import.updateMany({
        where: { id: importId, userId },
        data: {
          status: "UNDONE",
          undoneAt: now,
          lastActivityAt: now,
          fileAnswers: Prisma.DbNull,
          staged: storedStaged(undoneStaged((found?.staged as StoredStaged | null | undefined) ?? null)),
        },
      });
    });
    return { pledges: removedPledges, customers: removedCustomers, itemTypes: removedTypes.count, itemTypesKept: types.length - free.length };
  }, COMMIT_TX);
}
