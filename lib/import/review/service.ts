// lib/import/review/service.ts
//
// The flows behind the import API routes: propose a mapping, confirm it,
// change answers or rows, read. Every flow that changes anything ends in one
// fresh staging run whose result replaces what was stored (store.saveStage).
// The caller passes the internal User.id from requireImportAccess().

import "server-only";
import { FIELD_KEYS, type FieldKey } from "../ai/fields";
import { normalizeHeader } from "../ai/headerSignature";
import { type ManualReason, mapColumns } from "../ai/mapColumns";
import type { ColumnMapping, FieldMapping } from "../ai/mappingSchema";
import { readAiConfig } from "../ai/provider";
import type { CellValue } from "../parse";
import type { StageContext, StageResult } from "../stage";
import type { ChangeOps } from "./changes";
import { applyOps } from "./changes";
import { labelKey } from "../stage/itemType";
import { ImportHttpError, badRequest, conflict, notFound, unknownItemType } from "./http";
import {
  type ImportState,
  type MappingSourceName,
  type StagedSummary,
  type StoredStaged,
  flatten,
  runStage,
  sourceMeta,
  summarize,
  withoutLines,
} from "./restage";
import {
  type AnswersPatch,
  type MappingConfirmSchema,
  type ListQuerySchema,
  type ReadQuerySchema,
  mergeAnswers,
  sameMapping,
  toConfirmedMapping,
  withoutColumnValueAnswers,
} from "./schemas";
import {
  type LoadedImport,
  findCachedMapping,
  loadContext,
  loadImport,
  listImports,
  loadRows,
  loadSourceTable,
  loadState,
  loadUndoInputs,
  reserveAiCall,
  saveProposal,
  saveStage,
} from "./store";
import { undoableImportIds } from "./undoable";
import type { z } from "zod";

// ─── Mapping proposal ────────────────────────────────────────────────────────

export type MappingProposal = {
  source: MappingSourceName;
  mapping: ColumnMapping | null;
  /** Why the owner maps by hand: a code only. */
  reason?: ManualReason | "AI_LIMIT";
};

/** A cached mapping, with its columns named as this sheet's headers write them. Null if a column is missing. */
export function fitCachedMapping(cached: ColumnMapping, headers: readonly string[]): ColumnMapping | null {
  const byForm = new Map<string, string>();
  for (const header of headers) if (!byForm.has(normalizeHeader(header))) byForm.set(normalizeHeader(header), header);
  const fields = {} as Record<FieldKey, FieldMapping>;
  for (const field of FIELD_KEYS) {
    const column = cached.fields?.[field]?.column ?? null;
    const here = column === null ? null : byForm.get(normalizeHeader(column));
    if (here === undefined) return null;
    fields[field] = { column: here, confidence: 1 };
  }
  if (!["ROW_PER_PLEDGE", "ROW_PER_ITEM", "CUSTOMERS_ONLY", "UNSURE"].includes(cached.layout)) return null;
  return { layout: cached.layout, fields, questions: [] };
}

const headersOf = (found: LoadedImport): string[] => (found.staged as StoredStaged | null)?.source.headers ?? [];

/**
 * Cache first (the shop's own confirmed mapping for the same header row; not
 * counted), then one AI call inside the daily limit, else manual mapping.
 * Never an error for the owner: every failure ends in "map it by hand".
 */
/** How long a reserved AI attempt counts as still running (longer than any function may run). */
export const AI_IN_FLIGHT_MS = 90_000;

export async function proposeMapping(userId: string, importId: string, now = new Date()): Promise<MappingProposal> {
  const found = await loadImport(userId, importId);
  if (!found) throw notFound();
  // Asked again: the stored proposal, so one import can never use two AI calls.
  if (found.mappingSource !== null || found.status === "IN_REVIEW") {
    return { source: found.mappingSource ?? "MANUAL", mapping: (found.mapping as ColumnMapping | null) ?? null };
  }
  if (found.status !== "UPLOADED" && found.status !== "MAPPED") throw conflict("NOT_OPEN");

  const save = async (mapping: ColumnMapping | null, source: MappingSourceName, reason?: MappingProposal["reason"]) => {
    if (!(await saveProposal(userId, importId, mapping, source))) throw conflict("CONFLICT");
    return { source, mapping, ...(reason === undefined ? {} : { reason }) };
  };

  // This import's one AI attempt is reserved but no proposal is stored yet: an
  // earlier request is still waiting for the model (a refresh, another tab).
  // Answer "in progress" and store nothing, so the first request's result is
  // not raced by an empty manual proposal. A reservation older than any request
  // can live (functions stop at 60 s) belongs to a request that died: that
  // attempt failed, and it is never made again.
  if (found.aiCalledAt !== null) {
    if (now.getTime() - found.aiCalledAt.getTime() < AI_IN_FLIGHT_MS) {
      throw new ImportHttpError(409, "MAPPING_IN_PROGRESS", "Your columns are still being read. This can take up to a minute.");
    }
    return save(null, "MANUAL", "TIMEOUT");
  }

  if (found.headerSignature !== null) {
    const cached = await findCachedMapping(userId, importId, found.headerSignature);
    const fitted = cached === null ? null : fitCachedMapping(cached, headersOf(found));
    if (fitted !== null) return save(fitted, "CACHE");
  }

  if (readAiConfig() === null) return save(null, "MANUAL", "NOT_CONFIGURED");
  if (!(await reserveAiCall(userId, importId))) return save(null, "MANUAL", "AI_LIMIT");

  const state = await loadState(userId, importId);
  if (!state) throw notFound();
  const result = await mapColumns({ headers: state.table.headers, rows: state.table.rows });
  return result.status === "ok" ? save(result.mapping, "AI") : save(null, "MANUAL", result.reason);
}

// ─── Staging changes ─────────────────────────────────────────────────────────

export type StageResponse = { status: "IN_REVIEW"; revision: number } & StagedSummary;

async function stageAndSave(
  state: ImportState,
  context: StageContext,
  change: { ops?: ChangeOps; answers?: Record<string, unknown>; mapping?: { value: ColumnMapping; source: MappingSourceName } },
  /** Refuses the change (throws) after seeing its result; nothing is saved then. */
  check?: (result: StageResult) => void,
): Promise<StageResponse> {
  const next: ImportState = {
    ...state,
    mapping: change.mapping?.value ?? state.mapping,
    answers: change.answers ?? state.answers,
    changes: change.ops ? applyOps(state.changes, change.ops) : state.changes,
  };
  const result = runStage(next, context);
  check?.(result);
  const stage = summarize(result, next.changes);
  const revision = await saveStage(state.userId, state.id, {
    revision: state.revision,
    staged: { source: sourceMeta(state.table), stage },
    rows: flatten(result),
    ...change,
  });
  // The Item types step's lines are read on their own (?itemTypes=1): up to 2,000 of them.
  return { status: "IN_REVIEW", revision, ...withoutLines(stage) };
}

/**
 * The owner confirms (or later changes) the mapping. A different mapping
 * keeps the row edits and clears the file-wide answers about a column's
 * values, so those are asked again.
 */
export async function confirmMapping(
  userId: string,
  importId: string,
  body: z.infer<typeof MappingConfirmSchema>,
): Promise<StageResponse> {
  const state = await loadState(userId, importId);
  if (!state) throw notFound();
  if (!["UPLOADED", "MAPPED", "IN_REVIEW"].includes(state.status)) throw conflict("NOT_OPEN");
  const checked = toConfirmedMapping(body, state.table.headers);
  if (!checked.ok) throw badRequest(checked.problem);

  const changed = state.mappingConfirmed && state.mapping !== null && !sameMapping(state.mapping, checked.mapping);
  return stageAndSave(state, await loadContext(userId), {
    mapping: { value: checked.mapping, source: state.mappingSource ?? "MANUAL" },
    ...(changed ? { answers: withoutColumnValueAnswers(state.answers) } : {}),
  });
}

/** Loads an import that is in review, with a staging result of its current state to resolve row references against. */
async function inReview(userId: string, importId: string) {
  const state = await loadState(userId, importId);
  if (!state) throw notFound();
  if (state.status !== "IN_REVIEW" || state.mapping === null) throw conflict("NOT_IN_REVIEW");
  const context = await loadContext(userId);
  return { state, context };
}

export async function patchAnswers(userId: string, importId: string, patch: AnswersPatch): Promise<StageResponse> {
  const { state, context } = await inReview(userId, importId);
  // A link may only point at one of this shop's own customers.
  for (const answer of Object.values(patch.existingCustomers ?? {})) {
    if (answer?.action === "LINK" && !context.existingCustomers.some((customer) => customer.id === answer.customerId)) {
      throw badRequest("UNKNOWN_CUSTOMER");
    }
  }
  // An existing type must be in the shared list as it is after this change (a new type of this patch counts).
  const mapped = Object.values(patch.itemTypes ?? {}).flatMap((answer) => (answer?.action === "MAP" ? [labelKey(answer.label)] : []));
  return stageAndSave(state, context, { answers: mergeAnswers(state.answers, patch) }, (result) => {
    const known = new Set(result.itemTypeList.map((entry) => labelKey(entry.label)));
    if (mapped.some((wanted) => !known.has(wanted))) throw unknownItemType();
  });
}

/** A row change: `build` gets the current state and a fresh staging result of it, and returns the changes to store. */
export async function changeRows(
  userId: string,
  importId: string,
  build: (state: ImportState, current: StageResult) => ChangeOps,
): Promise<StageResponse> {
  const { state, context } = await inReview(userId, importId);
  return stageAndSave(state, context, { ops: build(state, runStage(state, context)) });
}

// ─── List ────────────────────────────────────────────────────────────────────

/**
 * The shop's imports, newest first: identity, status, times, and the counts
 * and blockers numbers of the latest staging run. Nothing staged and no cell
 * value leaves here: `staged` is read only to pick the two number blocks.
 */
export async function listShopImports(userId: string, query: z.infer<typeof ListQuerySchema>) {
  const [{ total, rows }, undo] = await Promise.all([listImports(userId, query.page, query.pageSize), loadUndoInputs(userId)]);
  const undoable = undoableImportIds(undo.imports, undo.firstRecordAt);
  return {
    page: query.page,
    pageSize: query.pageSize,
    total,
    imports: rows.map((row) => {
      const stage = (row.staged as StoredStaged | null)?.stage ?? null;
      return {
        id: row.id,
        status: row.status,
        fileName: row.fileName,
        createdAt: row.createdAt,
        lastActivityAt: row.lastActivityAt,
        counts: stage?.counts ?? null,
        blockers: stage?.blockers ?? null,
        /** Undo may be offered (undo's own checks still run when it is pressed). */
        undoable: undoable.has(row.id),
      };
    }),
  };
}

// ─── Samples ─────────────────────────────────────────────────────────────────

export const SAMPLE_ROWS = 50;
export const SAMPLES_PER_COLUMN = 3;

/** A cell as text for the owner: numbers as written, dates as YYYY-MM-DD, booleans as words. */
function sampleText(value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return "";
}

/**
 * Up to 3 distinct non-empty values per column from the first 50 data rows, for
 * the mapping screen. The owner's own file, shown only to that shop; nothing is
 * stored or logged. Only while the import can still be mapped or reviewed.
 */
export async function readSamples(userId: string, importId: string) {
  const found = await loadImport(userId, importId);
  if (!found) throw notFound();
  if (found.status !== "UPLOADED" && found.status !== "MAPPED" && found.status !== "IN_REVIEW") throw conflict("NOT_OPEN");
  const table = await loadSourceTable(userId, importId);
  if (!table) throw notFound();
  const rows = table.rows.slice(0, SAMPLE_ROWS);
  return {
    columns: table.headers.map((header, at) => {
      const values: string[] = [];
      for (const row of rows) {
        const text = sampleText(row.cells[at] ?? null);
        if (text !== "" && !values.includes(text)) values.push(text);
        if (values.length === SAMPLES_PER_COLUMN) break;
      }
      return { header, values };
    }),
  };
}

// ─── Read ────────────────────────────────────────────────────────────────────

/** The import as the owner sees it. Headers and source metadata only: never the parsed table. */
/**
 * The stored summary with the Item types step's lines and shared list. An
 * import staged before the step existed has neither until its next change:
 * the whole summary comes from a fresh staging run here (lines, list, and the
 * blockers, questions and counts that go with them; never the stored ones,
 * which knew nothing of the step), read only (nothing is saved), so it opens
 * on the step as it is (owner decision A2). Commit start re-stages anyway.
 */
async function withItemTypes(userId: string, importId: string, status: string, stage: StagedSummary | null): Promise<StagedSummary | null> {
  if (stage === null || status !== "IN_REVIEW" || (stage.itemTypeLines !== undefined && stage.itemTypeList !== undefined)) return stage;
  const state = await loadState(userId, importId);
  if (!state || state.mapping === null) return stage;
  return summarize(runStage(state, await loadContext(userId)), state.changes);
}

export async function readImport(userId: string, importId: string, query: z.infer<typeof ReadQuerySchema>) {
  const found = await loadImport(userId, importId);
  if (!found) throw notFound();
  const stored = found.staged as StoredStaged | null;
  const stage = await withItemTypes(userId, importId, found.status, stored?.stage ?? null);
  const staged: StoredStaged | null = stored === null ? null : { ...stored, stage: stage === null ? null : query.itemTypes === "1" ? stage : withoutLines(stage) };
  const body = {
    id: found.id,
    status: found.status,
    revision: found.revision,
    fileName: found.fileName,
    sheetName: found.sheetName,
    source: staged?.source ?? null,
    mapping: found.mapping as ColumnMapping | null,
    mappingSource: found.mappingSource,
    mappingConfirmed: found.mappingConfirmedAt !== null,
    answers: (found.fileAnswers as Record<string, unknown> | null) ?? {},
    stage: staged?.stage ?? null,
    createdAt: found.createdAt,
    lastActivityAt: found.lastActivityAt,
    // The stored failure message is a fixed text per failure code (commit/store.ts FAILURE_MESSAGE).
    error: found.status === "FAILED" ? found.error : null,
    commitCounts: (found.counts as Record<string, number> | null) ?? null,
    committedAt: found.committedAt,
    /** Undo may be offered: the list's rule, computed only for an import that wrote or tried to write. */
    undoable:
      found.status === "COMMITTED" || found.status === "FAILED"
        ? await loadUndoInputs(userId).then((inputs) => undoableImportIds(inputs.imports, inputs.firstRecordAt).has(found.id))
        : false,
  };
  if (query.kind === undefined || staged?.stage == null) return body;

  const { page, pageSize } = query;
  if (query.kind === "EXCLUDED") {
    // The one read that needs the parsed sheet; only the requested page of excluded rows leaves the server.
    const state = await loadState(userId, importId);
    if (!state) throw new ImportHttpError(404, "NOT_FOUND", "Not Found");
    const excluded = state.changes
      .filter((change) => change.kind === "EXCLUDE")
      .sort((a, b) => a.rowNumber - b.rowNumber);
    const byNumber = new Map(state.table.rows.map((row) => [row.rowNumber, row.cells]));
    const rows = excluded.slice((page - 1) * pageSize, page * pageSize).map((change) => {
      const cells: Record<string, CellValue> = {};
      state.table.headers.forEach((header, at) => {
        const value = byNumber.get(change.rowNumber)?.[at] ?? null;
        if (value !== null && value !== "") cells[header] = value;
      });
      return { rowNumber: change.rowNumber, scope: change.value === "ITEM" ? "ITEM" : "ROW", cells };
    });
    return { ...body, rows: { kind: query.kind, page, pageSize, total: excluded.length, rows } };
  }

  const { total, rows } = await loadRows(userId, importId, query.kind, page, pageSize, query.filter === "problems");
  return { ...body, rows: { kind: query.kind, page, pageSize, total, rows } };
}
