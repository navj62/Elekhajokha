// lib/import/review/restage.ts
//
// From what is stored for an import (parsed sheet, confirmed mapping, answers,
// the owner's row changes) to a fresh staging result and the rows to store.
// Pure: no database. Every change to an import ends in one run of this, and
// the stored rows and summary are replaced together, so no issue, check or
// blocker number is ever kept from an older run (docs/import-notes.md).

import "server-only";
import type { FieldKey } from "../ai/fields";
import type { ColumnMapping } from "../ai/mappingSchema";
import type { CellValue, MergedRange, Table } from "../parse";
import {
  type FileAnswers,
  type FileQuestion,
  type ImportBlockers,
  type ItemTypeEntry,
  type ItemTypeLine,
  type Notice,
  type RowChanges,
  type RowExclusion,
  type StageContext,
  type StageCounts,
  type StageResult,
  getImportBlockers,
  stageImport,
} from "../stage";
import type { ImportIssue } from "../types";

export type ChangeKind = "EDIT" | "ANSWER" | "EXCLUDE" | "PLACE";

/** One row of import_row_changes. */
export type StoredChange = { rowNumber: number; kind: ChangeKind; field: string; value: unknown };

export type ImportStatusName = "UPLOADED" | "MAPPED" | "IN_REVIEW" | "COMMITTING" | "COMMITTED" | "FAILED" | "UNDONE" | "DISCARDED";
export type MappingSourceName = "AI" | "CACHE" | "MANUAL";

/** Everything stored for one import that staging needs. */
export type ImportState = {
  id: string;
  userId: string;
  status: ImportStatusName;
  revision: number;
  mapping: ColumnMapping | null;
  mappingConfirmed: boolean;
  mappingSource: MappingSourceName | null;
  answers: Record<string, unknown>;
  table: Table;
  merges: MergedRange[];
  changes: StoredChange[];
};

/** What the read route may say about the parsed sheet: never its rows. */
export type SourceMeta = {
  headers: string[];
  headerRowNumber: number;
  rowCount: number;
  skipped: Table["skipped"];
};

/** File-level output of one staging run. */
export type StagedSummary = {
  layout: StageResult["layout"];
  openQuestions: FileQuestion[];
  notices: Notice[];
  counts: StageCounts;
  blockers: ImportBlockers;
  newItemTypes: string[];
  /** Sheet rows the owner excluded (whole rows and single items). */
  excludedRows: number;
  /**
   * The lines of the Item types step. Stored with the summary but sent only on
   * request (`?itemTypes=1`): there can be 2,000. Missing on imports staged
   * before the step existed, until their next change.
   */
  itemTypeLines?: ItemTypeLine[];
  /** The shared item type list every dropdown reads (D3). Missing as above. */
  itemTypeList?: ItemTypeEntry[];
};

/** The JSON kept in Import.staged. `stage` is null until the mapping is confirmed. */
export type StoredStaged = { source: SourceMeta; stage: StagedSummary | null };

/** The JSON kept in ImportRow.data: the normalized values plus what identifies the staged entity. */
export type StoredRowData = {
  rowRef: string;
  rowNumbers: number[];
  /** Normalized values, shaped for the target schema of the row's kind. */
  values: Record<string, unknown>;
  /** CUSTOMER: set when the owner linked the customer to an existing one. */
  link?: { customerId: string } | null;
  notice?: string;
  /** UNPLACED_ITEM: the pledges the item can be placed into. */
  candidates?: { rowRef: string; customerRef: string }[];
  /** ITEM / UNPLACED_ITEM: the owner chose the item's type on the row itself. */
  ownType?: true;
};

export type StoredRow = {
  kind: "CUSTOMER" | "PLEDGE" | "ITEM" | "UNPLACED_ITEM";
  rowNumber: number;
  customerRef: string | null;
  pledgeRef: string | null;
  data: StoredRowData;
  raw: Record<string, CellValue>;
  issues: ImportIssue[];
  problemCount: number;
};

export function sourceMeta(table: Table): SourceMeta {
  return { headers: table.headers, headerRowNumber: table.headerRowNumber, rowCount: table.rows.length, skipped: table.skipped };
}

/** The stored row changes in the shape the staging engine takes. */
export function toRowChanges(changes: readonly StoredChange[]): RowChanges {
  const overrides = new Map<number, Partial<Record<FieldKey, CellValue>>>();
  const rowAnswers = new Map<number, Partial<Record<FieldKey, string>>>();
  const exclusions = new Map<number, RowExclusion>();
  const placements = new Map<number, number>();
  for (const change of changes) {
    if (change.kind === "EDIT") {
      const value = typeof change.value === "string" ? change.value : null;
      overrides.set(change.rowNumber, { ...overrides.get(change.rowNumber), [change.field as FieldKey]: value });
    } else if (change.kind === "ANSWER") {
      if (typeof change.value !== "string") continue;
      rowAnswers.set(change.rowNumber, { ...rowAnswers.get(change.rowNumber), [change.field as FieldKey]: change.value });
    } else if (change.kind === "EXCLUDE") {
      exclusions.set(change.rowNumber, change.value === "ITEM" ? "ITEM" : "ROW");
    } else if (typeof change.value === "number") {
      placements.set(change.rowNumber, change.value);
    }
  }
  return { overrides, rowAnswers, exclusions, placements };
}

/** One fresh staging run over the stored state. The mapping must be confirmed. */
export function runStage(state: ImportState, context: StageContext, now?: Date): StageResult {
  if (state.mapping === null) throw new Error("runStage: no mapping");
  return stageImport({
    table: state.table,
    merges: state.merges,
    mapping: state.mapping,
    answers: state.answers as FileAnswers,
    context,
    rowChanges: toRowChanges(state.changes),
    ...(now === undefined ? {} : { now }),
  });
}

export function summarize(result: StageResult, changes: readonly StoredChange[]): StagedSummary {
  return {
    layout: result.layout,
    openQuestions: result.openQuestions,
    notices: result.notices,
    counts: result.counts,
    blockers: getImportBlockers(result),
    newItemTypes: result.newItemTypes,
    excludedRows: changes.filter((change) => change.kind === "EXCLUDE").length,
    itemTypeLines: result.itemTypeLines,
    itemTypeList: result.itemTypeList,
  };
}

/** The summary as replies send it: everything but the Item types step's lines. */
export function withoutLines(stage: StagedSummary): StagedSummary {
  const rest = { ...stage };
  delete rest.itemTypeLines;
  return rest;
}

/** The staged entities as rows of import_rows. Items are rows of their own, linked by pledgeRef. */
export function flatten(result: StageResult): StoredRow[] {
  const rows: StoredRow[] = [];
  for (const customer of result.customers) {
    rows.push({
      kind: "CUSTOMER",
      rowNumber: customer.rowNumbers[0] ?? 0,
      customerRef: customer.customerRef,
      pledgeRef: null,
      data: {
        rowRef: customer.rowRef,
        rowNumbers: customer.rowNumbers,
        values: customer.data,
        link: customer.link,
        ...(customer.notice === undefined ? {} : { notice: customer.notice }),
      },
      raw: customer.raw,
      issues: customer.issues,
      problemCount: customer.issues.length,
    });
  }
  for (const pledge of result.pledges) {
    rows.push({
      kind: "PLEDGE",
      rowNumber: pledge.rowNumbers[0] ?? 0,
      customerRef: pledge.customerRef,
      pledgeRef: pledge.pledgeRef,
      data: { rowRef: pledge.rowRef, rowNumbers: pledge.rowNumbers, values: pledge.data },
      raw: pledge.raw,
      issues: pledge.issues,
      // A pledge counts its items' issues, so "with problems" finds it.
      problemCount: pledge.issues.length + pledge.items.reduce((sum, item) => sum + item.issues.length, 0),
    });
    for (const item of pledge.items) {
      rows.push({
        kind: "ITEM",
        rowNumber: item.rowNumber,
        customerRef: pledge.customerRef,
        pledgeRef: pledge.pledgeRef,
        data: { rowRef: item.rowRef, rowNumbers: [item.rowNumber], values: item.data, ...(item.ownType ? { ownType: true as const } : {}) },
        raw: item.raw,
        issues: item.issues,
        problemCount: item.issues.length,
      });
    }
  }
  for (const item of result.unplacedItems) {
    rows.push({
      kind: "UNPLACED_ITEM",
      rowNumber: item.rowNumber,
      customerRef: null,
      pledgeRef: item.pledgeRef,
      data: {
        rowRef: item.rowRef,
        rowNumbers: [item.rowNumber],
        values: item.data,
        candidates: item.candidates,
        ...(item.ownType ? { ownType: true as const } : {}),
      },
      raw: item.raw,
      issues: item.issues,
      problemCount: item.issues.length,
    });
  }
  return rows;
}
