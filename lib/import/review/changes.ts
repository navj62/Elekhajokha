// lib/import/review/changes.ts
//
// Turns one request about a staged row (edit, exclude, answer, place) into the
// row changes to store. A staged customer or pledge can span several sheet
// rows, and row changes are keyed by sheet row, so each request is resolved
// against a fresh staging result of the current state. Pure: no database.

import "server-only";
import type { z } from "zod";
import type { FieldKey } from "../ai/fields";
import { normalizeMobile, splitNameAndMobile } from "../normalize/mobile";
import { isEmptyCell } from "../normalize/result";
import type { CellValue } from "../parse";
import { type StageResult, type StagedItem, type StagedPledge, resolveColumns } from "../stage";
import { labelKey } from "../stage/itemType";
import { conflict, unknownItemType } from "./http";
import type { ImportState, StoredChange } from "./restage";
import type { RowAnswerSchema, RowEditSchema, RowExcludeSchema, RowPlaceSchema } from "./schemas";

/** `field` left out of a removal means "whatever the field". */
export type ChangeOps = {
  remove: { rowNumber: number; kind: StoredChange["kind"]; field?: string }[];
  put: StoredChange[];
};

const sameKey = (a: { rowNumber: number; kind: string; field: string }, b: { rowNumber: number; kind: string; field?: string }) =>
  a.rowNumber === b.rowNumber && a.kind === b.kind && (b.field === undefined || a.field === b.field);

/** The stored changes after the operations: removals first, then each put replaces its key. */
export function applyOps(changes: readonly StoredChange[], ops: ChangeOps): StoredChange[] {
  const kept = changes.filter(
    (change) => !ops.remove.some((gone) => sameKey(change, gone)) && !ops.put.some((put) => sameKey(change, put)),
  );
  return [...kept, ...ops.put];
}

const rowOf = (rowRef: string): number => Number(rowRef.slice(rowRef.indexOf(":") + 1));
const kindOf = (rowRef: string): string => rowRef.slice(0, rowRef.indexOf(":"));

function findItem(result: StageResult, rowRef: string): { item: StagedItem; pledge: StagedPledge | null } | null {
  for (const pledge of result.pledges) {
    const item = pledge.items.find((entry) => entry.rowRef === rowRef);
    if (item) return { item, pledge };
  }
  const unplaced = result.unplacedItems.find((entry) => entry.rowRef === rowRef);
  return unplaced ? { item: unplaced, pledge: null } : null;
}

/** The value a sheet row holds for a field right now: the owner's edit, else the file's cell. */
function currentCell(state: ImportState, rowNumber: number, field: FieldKey): CellValue {
  const edit = state.changes.find((change) => change.kind === "EDIT" && change.rowNumber === rowNumber && change.field === field);
  if (edit) return typeof edit.value === "string" ? edit.value : null;
  if (state.mapping === null) return null;
  const at = resolveColumns(state.table.headers, state.mapping)[field];
  if (at === undefined) return null;
  return state.table.rows.find((row) => row.rowNumber === rowNumber)?.cells[at] ?? null;
}

/**
 * The sheet rows an edit of a staged entity is written to.
 *  - customer: every row of the customer, so the rows stay one customer;
 *  - pledge: the row the pledge's values are read from, plus its rows that
 *    already say something in that column (so they cannot contradict it);
 *    never a blank continuation row, which would stop being one;
 *  - item: its own row.
 */
function editRows(state: ImportState, result: StageResult, rowRef: string, field: FieldKey): number[] {
  const kind = kindOf(rowRef);
  if (kind !== field.slice(0, field.indexOf("."))) throw conflict("FIELD_NOT_ON_ROW");
  if (kind === "customer") {
    const customer = result.customers.find((entry) => entry.rowRef === rowRef);
    if (!customer) throw conflict("ROW_NOT_FOUND");
    return customer.rowNumbers;
  }
  if (kind === "pledge") {
    const pledge = result.pledges.find((entry) => entry.rowRef === rowRef);
    if (!pledge) throw conflict("ROW_NOT_FOUND");
    const [head, ...rest] = pledge.rowNumbers;
    if (head === undefined) throw conflict("ROW_NOT_FOUND");
    return [head, ...rest.filter((rowNumber) => !isEmptyCell(currentCell(state, rowNumber, field)))];
  }
  if (!findItem(result, rowRef)) throw conflict("ROW_NOT_FOUND");
  return [rowOf(rowRef)];
}

export function editOps(state: ImportState, result: StageResult, body: z.infer<typeof RowEditSchema>): ChangeOps {
  const rows = editRows(state, result, body.rowRef, body.field);
  // A row's item type is chosen from the shared list (owner decisions D3, D6), never typed.
  if (body.field === "item.itemType" && "value" in body) {
    const wanted = labelKey(body.value ?? "");
    if (!result.itemTypeList.some((entry) => labelKey(entry.label) === wanted)) throw unknownItemType();
  }
  // A new value makes an earlier answer about the old value meaningless.
  const remove: ChangeOps["remove"] = rows.map((rowNumber) => ({ rowNumber, kind: "ANSWER", field: body.field }));
  if ("reset" in body) {
    return { remove: [...remove, ...rows.map((rowNumber) => ({ rowNumber, kind: "EDIT" as const, field: body.field }))], put: [] };
  }
  const value = body.value === null || body.value.trim() === "" ? null : body.value;
  return { remove, put: rows.map((rowNumber) => ({ rowNumber, kind: "EDIT", field: body.field, value })) };
}

/**
 * Excluding is always a set of sheet rows (owner rule). A customer takes
 * their pledges' rows along; a pledge that is the customer's only row takes
 * the customer along. One item of a pledge with several items is dropped on
 * its own; the last item is not: the owner excludes the pledge.
 */
export function excludeOps(result: StageResult, body: z.infer<typeof RowExcludeSchema>): ChangeOps {
  if (body.action === "include") {
    return { remove: body.rowNumbers.map((rowNumber) => ({ rowNumber, kind: "EXCLUDE" })), put: [] };
  }
  const whole = (rowNumbers: readonly number[]): ChangeOps => ({
    remove: [],
    put: [...new Set(rowNumbers)].map((rowNumber) => ({ rowNumber, kind: "EXCLUDE", field: "", value: "ROW" })),
  });
  const kind = kindOf(body.rowRef);
  if (kind === "customer") {
    const customer = result.customers.find((entry) => entry.rowRef === body.rowRef);
    if (!customer) throw conflict("ROW_NOT_FOUND");
    const pledges = result.pledges.filter((pledge) => pledge.customerRef === customer.customerRef);
    return whole([...customer.rowNumbers, ...pledges.flatMap((pledge) => pledge.rowNumbers)]);
  }
  if (kind === "pledge") {
    const pledge = result.pledges.find((entry) => entry.rowRef === body.rowRef);
    if (!pledge) throw conflict("ROW_NOT_FOUND");
    return whole(pledge.rowNumbers);
  }
  const found = findItem(result, body.rowRef);
  if (!found) throw conflict("ROW_NOT_FOUND");
  if (found.pledge === null) return whole([found.item.rowNumber]);
  if (found.pledge.items.length <= 1) throw conflict("LAST_ITEM");
  return { remove: [], put: [{ rowNumber: found.item.rowNumber, kind: "EXCLUDE", field: "", value: "ITEM" }] };
}

/** The customer's sheet rows whose mobile (or name, when the file has no mobile column) holds two numbers. */
function twoMobileRows(state: ImportState, rowNumbers: readonly number[]): number[] {
  const ctx = { rowRef: "", field: "mobile" };
  const hasColumn = state.mapping !== null && resolveColumns(state.table.headers, state.mapping)["customer.mobile"] !== undefined;
  return rowNumbers.filter((rowNumber) => {
    const result = hasColumn
      ? normalizeMobile(currentCell(state, rowNumber, "customer.mobile"), ctx)
      : splitNameAndMobile(currentCell(state, rowNumber, "customer.name"), ctx);
    return "kind" in result && result.kind === "question";
  });
}

/** An answer is only taken for a question that is open on that row right now. */
export function answerOps(state: ImportState, result: StageResult, body: z.infer<typeof RowAnswerSchema>): ChangeOps {
  const field = body.field.slice(body.field.indexOf(".") + 1);
  if (kindOf(body.rowRef) !== body.field.slice(0, body.field.indexOf("."))) throw conflict("FIELD_NOT_ON_ROW");

  if (body.field === "customer.mobile") {
    const customer = result.customers.find((entry) => entry.rowRef === body.rowRef);
    const question = customer?.issues.find((issue) => issue.kind === "question" && issue.field === field);
    if (!customer || !question?.options?.includes(body.choice)) throw conflict("NO_SUCH_QUESTION");
    const rows = twoMobileRows(state, customer.rowNumbers);
    if (rows.length === 0) throw conflict("NO_SUCH_QUESTION");
    // The chosen number is the cell's value from now on: an edit, not an answer.
    return { remove: [], put: rows.map((rowNumber) => ({ rowNumber, kind: "EDIT", field: body.field, value: body.choice })) };
  }

  const found = findItem(result, body.rowRef);
  if (!found?.item.issues.some((issue) => issue.kind === "question" && issue.field === field)) throw conflict("NO_SUCH_QUESTION");
  return { remove: [], put: [{ rowNumber: found.item.rowNumber, kind: "ANSWER", field: body.field, value: body.choice }] };
}

/** Puts an unplaced item into one of its candidate pledges, or takes a placed item out again. */
export function placeOps(result: StageResult, body: z.infer<typeof RowPlaceSchema>): ChangeOps {
  const rowNumber = rowOf(body.rowRef);
  if (body.pledgeRowRef === null) return { remove: [{ rowNumber, kind: "PLACE" }], put: [] };
  const item = result.unplacedItems.find((entry) => entry.rowRef === body.rowRef);
  if (!item) throw conflict("ROW_NOT_FOUND");
  if (!item.candidates.some((candidate) => candidate.rowRef === body.pledgeRowRef)) throw conflict("NOT_A_CANDIDATE");
  return { remove: [], put: [{ rowNumber, kind: "PLACE", field: "", value: rowOf(body.pledgeRowRef) }] };
}
