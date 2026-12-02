// lib/import/stage/run.ts
//
// State shared by the staging steps of one run: the mapped columns, the
// answers, and the bags that collect file-wide questions and notices so each
// is recorded once however many rows raise it.

import type { FieldKey } from "../ai/fields";
import { type NormResult, isIssue } from "../normalize/result";
import type { CellValue, TableRow } from "../parse";
import type { ImportIssue } from "../types";
import type { ColumnIndex } from "./columns";
import type {
  DuplicatePersonRow,
  FileAnswers,
  FileQuestion,
  Metal,
  Notice,
  RowChanges,
  StageContext,
} from "./types";

export type Run = {
  headers: readonly string[];
  rows: readonly TableRow[];
  cols: ColumnIndex;
  answers: FileAnswers;
  context: StageContext;
  /** The owner's row edits, row answers, exclusions and placements. */
  changes: RowChanges;
  now: Date;
  questions: Map<string, FileQuestion>;
  notices: Map<string, Notice>;
  /** Item type and metal pairs seen, for the purity table question. */
  combos: Map<string, { itemType: string; metal: Metal }>;
  /** What each item built so far needs from the Item types step, in the order the items were built. */
  typeRequests: TypeRequest[];
  /** Type and metal pairs the purity table has no value for yet. */
  purityNeeded: Map<string, { itemType: string; metal: Metal }>;
  /** Lines of the "Possible duplicate people" table, by subject. */
  duplicates: Map<string, DuplicatePersonRow>;
};

/**
 * What one item needs from the Item types step. Recorded when the item is
 * built and settled once every item is (lib/import/stage/itemTypes.ts), because
 * a line's type can be a new type another line names.
 */
export type TypeRequest = {
  item: Draft & { rowRef: string; rowNumber: number; ownType?: true };
  /** typeKey of the item text as the file has it; "" when the text has no type words. */
  key: string;
  /** The text has a line on the step (it has type words and is not several items in one cell). */
  inLine: boolean;
  /** The item text as the file has it, cleaned of unusual spaces; "" when blank. */
  text: string;
  /** The type the owner chose on the row itself (an edit of item.itemType), or null. */
  ownChoice: string | null;
  /** The file's text could not be read (lost in export): reported unless the row has its own type. */
  textIssue: ImportIssue | null;
  /** The item name comes from the same cell as the type and has no value of its own. */
  nameFromText: boolean;
  metal: Metal | null;
  /** The metal cell holds something that is not a metal (already an error on the row). */
  metalFailed: boolean;
  /** Purity comes from the table per type and metal: looked up once the type is known. */
  purityTable: boolean;
  /** Where in the item's issues a type problem goes (the file text's own problem always goes first). */
  issueAt: number;
};

export function has(run: Run, key: FieldKey): boolean {
  return run.cols[key] !== undefined;
}

/** The owner edited this field on this row. */
export function edited(run: Run, row: TableRow, key: FieldKey): boolean {
  const edits = run.changes.overrides?.get(row.rowNumber);
  return edits !== undefined && key in edits;
}

/** The field has a value source on this row: a mapped column, or the owner's edit. */
export function hasFor(run: Run, row: TableRow, key: FieldKey): boolean {
  return has(run, key) || edited(run, row, key);
}

/** The value as the file has it, ignoring any edit. */
export function fileCell(run: Run, row: TableRow, key: FieldKey): CellValue {
  const at = run.cols[key];
  return at === undefined ? null : (row.cells[at] ?? null);
}

/** The value to stage: the owner's edit when there is one, else the file's. */
export function cell(run: Run, row: TableRow, key: FieldKey): CellValue {
  if (edited(run, row, key)) return run.changes.overrides?.get(row.rowNumber)?.[key] ?? null;
  return fileCell(run, row, key);
}

/** The owner's answer to a question on this row and field, if any. */
export function rowAnswer(run: Run, row: TableRow, key: FieldKey): string | undefined {
  return run.changes.rowAnswers?.get(row.rowNumber)?.[key];
}

export function header(run: Run, key: FieldKey): string {
  const at = run.cols[key];
  return at === undefined ? "" : (run.headers[at] ?? "");
}

/**
 * A column as the file has it. File-wide facts (date order, rate unit, the
 * 1, 2, 3 counter) are read from the file only, so one edit never changes how
 * every other row is read.
 */
export function column(run: Run, key: FieldKey): CellValue[] {
  return run.rows.map((row) => fileCell(run, row, key));
}

/** Records a file-wide question once; later calls only add to its row count. */
export function ask(run: Run, question: Omit<FileQuestion, "rowCount" | "decisions">, rows = 1): void {
  const existing = run.questions.get(question.id);
  if (existing) existing.rowCount += rows;
  else run.questions.set(question.id, { ...question, rowCount: rows, decisions: 1 });
}

/** Records a notice once and lists the rows it is about. */
export function note(run: Run, kind: string, rowNumber: number): void {
  const existing = run.notices.get(kind);
  if (existing) existing.rowNumbers.push(rowNumber);
  else run.notices.set(kind, { kind, message: "", rowNumbers: [rowNumber] });
}

/** A staged entity while it is being built. `pending` fields wait for a file-wide answer. */
export type Draft = {
  data: Record<string, unknown>;
  raw: Record<string, CellValue>;
  issues: ImportIssue[];
  pending: Set<string>;
  /** field -> the field it was copied from; a copied field does not repeat its source's error. */
  mirrors: Record<string, string>;
};

export function newDraft(): Draft {
  return { data: {}, raw: {}, issues: [], pending: new Set(), mirrors: {} };
}

/** Stores a normalizer result on a draft: the value, or the issue. Returns the value (null on an issue or blank). */
export function take<T>(draft: Draft, field: string, result: NormResult<T | null>): T | null {
  if (isIssue(result)) {
    draft.issues.push(result);
    return null;
  }
  if (result.value !== null) draft.data[field] = result.value;
  return result.value;
}

/** Keeps a link only when it is an https link; anything else is dropped and counted in a notice. */
export function httpsOrDrop(run: Run, value: CellValue, rowNumber: number): string | undefined {
  if (value === null) return undefined;
  const text = String(value).trim();
  if (text === "") return undefined;
  if (/^https:\/\/\S+$/.test(text)) return text;
  note(run, "PHOTO_DROPPED", rowNumber);
  return undefined;
}
