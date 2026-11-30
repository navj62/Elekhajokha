// lib/import/ui/rowState.ts
//
// Staged rows on the preview. Every change re-stages the import and replaces
// every staged row in the database, so the screens never hold a row's database
// id: rows are found by their stable reference ("customer:12", "pledge:12",
// "item:14"), the same one the API takes. After each change an open row sheet
// is found again by its reference, and the page is clamped when it emptied.

import { FIELD_KEYS, type FieldKey } from "../ai/fields";
import type { CellValue, ImportIssue, RowKind, StagedRow } from "./types";

export type RowGroup = "customer" | "pledge" | "item";

export const groupOfKind = (kind: RowKind): RowGroup =>
  kind === "CUSTOMER" ? "customer" : kind === "PLEDGE" ? "pledge" : "item";

/** The row's reference, as the API takes it. */
export const refOf = (row: StagedRow): string => row.data.rowRef;

/**
 * The row with this reference on the freshly loaded page (a pledge's items
 * included), or null when the row is no longer there (re-staged away,
 * excluded, merged into another customer, or on another page now).
 */
export function reresolve(ref: string, rows: readonly StagedRow[]): StagedRow | null {
  for (const row of rows) {
    if (refOf(row) === ref) return row;
    for (const item of row.items ?? []) if (refOf(item) === ref) return item;
  }
  return null;
}

export const pageCount = (total: number, pageSize: number): number => Math.max(1, Math.ceil(total / pageSize));

/** The page to show after a change: never past the last page, never below 1. */
export const clampPage = (page: number, total: number, pageSize: number): number =>
  Math.min(Math.max(1, Math.floor(page)), pageCount(total, pageSize));

/** An issue's field is unprefixed ("mobile"); the API's field keys are prefixed ("customer.mobile"). */
export function fieldKeyOf(kind: RowKind, issueField: string): FieldKey | null {
  const key = `${groupOfKind(kind)}.${issueField}`;
  return (FIELD_KEYS as readonly string[]).includes(key) ? (key as FieldKey) : null;
}

/** The fields an owner can edit on a row of this kind, in the target schema's order. */
export const editableFields = (kind: RowKind): FieldKey[] => FIELD_KEYS.filter((key) => key.startsWith(`${groupOfKind(kind)}.`));

/** A field's unprefixed name, as `values`, `raw` and issues use it. */
export const bareField = (field: FieldKey): string => field.slice(field.indexOf(".") + 1);

/** Issues of a row grouped by its prefixed field key; issues on no known field go under "". */
export function issuesByField(row: StagedRow): Map<string, ImportIssue[]> {
  const map = new Map<string, ImportIssue[]>();
  for (const issue of row.issues) {
    const key = fieldKeyOf(row.kind, issue.field) ?? "";
    map.set(key, [...(map.get(key) ?? []), issue]);
  }
  return map;
}

/** A staged or file value as text for display and as the starting text of an edit. */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return "";
}

export const cellText = (value: CellValue | undefined): string => valueText(value);

export type RowFlags = { errors: number; questions: number; checks: number };

/** A row's problems by kind, its pledge's items included. */
export function rowFlags(row: StagedRow): RowFlags {
  const all = [...row.issues, ...(row.items ?? []).flatMap((item) => item.issues)];
  return {
    errors: all.filter((issue) => issue.kind === "error").length,
    questions: all.filter((issue) => issue.kind === "question").length,
    checks: all.filter((issue) => issue.kind === "check").length,
  };
}

/** A short title for a row: the customer's name, the pledge number, the item's name or type. */
export function rowTitle(row: StagedRow): string {
  const values = row.data.values;
  const pick = (...keys: string[]) => keys.map((key) => valueText(values[key]) || valueText(row.raw[key])).find((text) => text !== "") ?? "";
  if (row.kind === "CUSTOMER") return pick("name") || "No name";
  if (row.kind === "PLEDGE") return pick("pledgeRef") ? `Pledge ${pick("pledgeRef")}` : `Pledge from row ${row.rowNumber}`;
  return pick("itemName", "itemType") || `Item on row ${row.rowNumber}`;
}
