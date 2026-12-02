// lib/import/ui/types.ts
//
// The shapes the import screens receive from /api/import/**, as JSON (dates are
// ISO strings). Client-safe: type imports from pure modules only; the server's
// own types are checked against these in tests/import/ui/types.test.ts, so the
// two cannot drift apart silently.

import type { FieldKey, Layout } from "../ai/fields";
import type { ColumnMapping } from "../ai/mappingSchema";
import type { ImportBlockers } from "../stage/blockers";
import type { FileAnswers, FileQuestion, ItemTypeEntry, ItemTypeLine, Notice, StageCounts, StageLayout } from "../stage/types";
import type { ImportIssue } from "../types";

export type { ColumnMapping, FieldKey, FileAnswers, FileQuestion, ImportBlockers, ImportIssue, ItemTypeEntry, ItemTypeLine, Layout, Notice, StageCounts };

export type CellValue = string | number | boolean | null;

export type ImportStatus = "UPLOADED" | "MAPPED" | "IN_REVIEW" | "COMMITTING" | "COMMITTED" | "FAILED" | "UNDONE" | "DISCARDED";
export type MappingSource = "AI" | "CACHE" | "MANUAL";

export type StageSummary = {
  layout: StageLayout | "UNSURE";
  openQuestions: FileQuestion[];
  notices: Notice[];
  counts: StageCounts;
  blockers: ImportBlockers;
  newItemTypes: string[];
  excludedRows: number;
  /** Only when read with `itemTypes: true` (up to 2,000 lines). */
  itemTypeLines?: ItemTypeLine[];
  /** The shared item type list every dropdown reads (D3). */
  itemTypeList?: ItemTypeEntry[];
};

export type SourceMeta = {
  headers: string[];
  headerRowNumber: number;
  rowCount: number;
  skipped: { blank: number; total: number; note: number; repeatedHeader: number };
};

export type CommitCounts = {
  customersCreated: number;
  customersLinked: number;
  pledges: number;
  items: number;
  itemTypesCreated: number;
  rowsExcluded: number;
};

export type CommitProgress = {
  pledges: { done: number; total: number };
  customers: { done: number; total: number };
};

export type RowKind = "CUSTOMER" | "PLEDGE" | "ITEM" | "UNPLACED_ITEM";
export type ReadKind = "CUSTOMER" | "PLEDGE" | "UNPLACED_ITEM" | "EXCLUDED";

export type RowData = {
  rowRef: string;
  rowNumbers: number[];
  values: Record<string, unknown>;
  link?: { customerId: string } | null;
  notice?: string;
  candidates?: { rowRef: string; customerRef: string }[];
  /** Item rows: the owner chose this item's type on the row itself (it keeps it when its line changes). */
  ownType?: true;
};

export type StagedRow = {
  rowNumber: number;
  kind: RowKind;
  customerRef: string | null;
  pledgeRef: string | null;
  data: RowData;
  raw: Record<string, CellValue>;
  issues: ImportIssue[];
  problemCount: number;
  items?: StagedRow[];
};

export type ExcludedRow = { rowNumber: number; scope: "ROW" | "ITEM"; cells: Record<string, CellValue> };

export type RowsPage =
  | { kind: "CUSTOMER" | "PLEDGE" | "UNPLACED_ITEM"; page: number; pageSize: number; total: number; rows: StagedRow[] }
  | { kind: "EXCLUDED"; page: number; pageSize: number; total: number; rows: ExcludedRow[] };

export type ImportRead = {
  id: string;
  status: ImportStatus;
  revision: number;
  fileName: string;
  sheetName: string | null;
  source: SourceMeta | null;
  mapping: ColumnMapping | null;
  mappingSource: MappingSource | null;
  mappingConfirmed: boolean;
  answers: FileAnswers;
  stage: StageSummary | null;
  createdAt: string;
  lastActivityAt: string;
  error: string | null;
  commitCounts: CommitCounts | null;
  committedAt: string | null;
  /** COMMITTED / FAILED only: undo may be offered (the server re-checks everything when it is pressed). */
  undoable: boolean;
  rows?: RowsPage;
};

export type StageResponse = { status: "IN_REVIEW"; revision: number } & StageSummary;

export type ListEntry = {
  id: string;
  status: ImportStatus;
  fileName: string;
  createdAt: string;
  lastActivityAt: string;
  counts: StageCounts | null;
  blockers: ImportBlockers | null;
  undoable: boolean;
};

export type ImportList = { page: number; pageSize: number; total: number; imports: ListEntry[] };

export type UploadReply =
  | { needsSheet: true; sheets: string[] }
  | {
      importId: string;
      sheetName: string;
      headers: string[];
      headerRowNumber: number;
      rowCount: number;
      skipped: SourceMeta["skipped"];
    };

export type MappingProposal = { source: MappingSource; mapping: ColumnMapping | null; reason?: string };
export type MappingConfirmBody = { layout: Layout; fields: Partial<Record<FieldKey, string | null>> };

export type Samples = { columns: { header: string; values: string[] }[] };

export type CommitStartReply = { status: "COMMITTING"; revision: number; total: { customers: number; pledges: number; items: number } };
export type ChunkReply = { status: "COMMITTING" | "COMMITTED"; done: boolean; progress: CommitProgress; counts?: CommitCounts };
export type ResumeReply = { status: "COMMITTING" };

export type UndoReply = { status: "UNDONE"; removed: { pledges: number; customers: number; itemTypes: number; itemTypesKept: number } };
export type UndoReason = { code: string; count: number; message: string };

export type CatalogueType = { id: string; label: string; isDefault: boolean };
export type ItemTypesReply = { defaults: CatalogueType[]; custom: CatalogueType[] };
