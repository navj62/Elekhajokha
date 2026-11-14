// lib/import/stage/columns.ts
//
// Applies the confirmed mapping to the table: which column feeds which field,
// merged cells filled down, and the "1, 2, 3 ..." counter check.

import { FIELD_KEYS, type FieldKey } from "../ai/fields";
import type { ColumnMapping } from "../ai/mappingSchema";
import { toAsciiDigits } from "../normalize/result";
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
