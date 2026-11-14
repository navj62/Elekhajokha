// lib/import/stage/columns.ts
//
// Applies the confirmed mapping to the table: which column feeds which field,
// merged cells filled down, and the "1, 2, 3 ..." counter check.

import { FIELD_KEYS, type FieldKey } from "../ai/fields";
import type { ColumnMapping } from "../ai/mappingSchema";
import { isEmptyCell, toAsciiDigits } from "../normalize/result";
import { type CellValue, type MergedRange, type TableRow, cellText } from "../parse";

export type ColumnIndex = Partial<Record<FieldKey, number>>;

/** Field -> 0-based column index. A column name that is not a header is ignored. */
export function resolveColumns(headers: readonly string[], mapping: ColumnMapping): ColumnIndex {
  const index: ColumnIndex = {};
  for (const key of FIELD_KEYS) {
    const column = mapping.fields[key]?.column ?? null;
    if (column === null) continue;
    const at = headers.indexOf(column);
    if (at >= 0) index[key] = at;
  }
  return index;
}

/**
 * Fields whose absence has a file-wide fallback: a question for the whole
 * file, or a rule that fills the field from another column.
 */
export const FIELDS_WITH_FALLBACK = [
  "customer.region", // REGION question
  "customer.address", // ADDRESS question
  "pledge.pledgeRef", // ROW_PER_ITEM: GROUP_ITEMS question
  "pledge.interestRate", // MISSING_RATE question
  "pledge.compoundingDuration", // COMPOUNDING question
  "pledge.allowCompounding", // taken from the COMPOUNDING answer
  "pledge.durationMonths", // not recorded
  "item.itemType", // fed from the item name column, then the Item setup table
  "item.itemName", // fed from the item type column
  "item.metalType", // from the item words, then the Item setup table
  "item.grossWeight", // SINGLE_WEIGHT question when the other weight column has values
  "item.netWeight", // SINGLE_WEIGHT question when the other weight column has values
  "item.purity", // PURITY question
] as const satisfies readonly FieldKey[];

/**
 * A mapped column with no value in any data row says nothing, so for a field
 * with a file-wide fallback it counts as not mapped: the fallback question is
 * asked instead of every row failing on a blank. Returns a new index.
 */
export function withoutEmptyColumns(index: ColumnIndex, rows: readonly TableRow[]): ColumnIndex {
  const out: ColumnIndex = { ...index };
  for (const key of FIELDS_WITH_FALLBACK) {
    const at = out[key];
    if (at !== undefined && rows.every((row) => isEmptyCell(row.cells[at] ?? null))) delete out[key];
  }
  return out;
}

/**
 * Copies the value of a vertically merged range (one column, several rows)
 * into the empty cells below it. The value sits in the top cell only; when the
 * top row is not a data row (a header band, a title) nothing is filled.
 * Returns new rows; the input is not changed.
 */
export function fillDownMerges(rows: readonly TableRow[], merges: readonly MergedRange[]): TableRow[] {
  const out = rows.map((row) => ({ rowNumber: row.rowNumber, cells: [...row.cells] }));
  const byNumber = new Map(out.map((row) => [row.rowNumber, row]));
  for (const range of merges) {
    if (range.left !== range.right || range.bottom <= range.top) continue;
    const column = range.left - 1;
    const value = byNumber.get(range.top)?.cells[column] ?? null;
    if (value === null || cellText(value) === "") continue;
    for (let n = range.top + 1; n <= range.bottom; n++) {
      const row = byNumber.get(n);
      if (row && column < row.cells.length && cellText(row.cells[column] ?? null) === "") {
        row.cells[column] = value;
      }
    }
  }
  return out;
}

/**
 * True when a column is a plain running number: 1, 2, 3 ... in row order with
 * no gap. Such a column numbers the rows, it does not identify pledges.
 */
export function isPlainCounter(values: readonly CellValue[]): boolean {
  if (values.length < 2) return false;
  return values.every((value, i) => {
    const text = toAsciiDigits(cellText(value)).replace(/\.0*$/, "").replace(/[.)]$/, "");
    return /^\d+$/.test(text) && Number(text) === i + 1;
  });
}
