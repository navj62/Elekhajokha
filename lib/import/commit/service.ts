// lib/import/commit/service.ts
//
// The flows behind the commit and undo routes. The caller passes the internal
// User.id from requireImportAccess(). Nothing here returns or logs a value
// from the file: replies carry statuses, codes and numbers.

import "server-only";
import { ImportHttpError, conflict, notFound } from "../review/http";
import { flatten, runStage, sourceMeta, summarize } from "../review/restage";
import { loadContext, loadState, saveStage } from "../review/store";
import {
  type ChunkResult,
  type UndoResult,
  commitChunk,
  failCommit,
  failureCodeOf,
  failureMessageOf,
  loadCommitImport,
  resumeCommit,
  startCommit,
  undoImport,
  undoneCount,
} from "./store";

export type StartReply = { status: "COMMITTING"; revision: number; total: { customers: number; pledges: number; items: number } };

/**
 * Start of a commit. The import is staged again with the shop's data as it is
 * now (customers and item types may have changed since the review), and
 * getImportBlockers must be clear. Then IN_REVIEW → COMMITTING.
 */
export async function beginCommit(userId: string, importId: string): Promise<StartReply> {
  const state = await loadState(userId, importId);
  if (!state) throw notFound();
  if (state.status !== "IN_REVIEW" || state.mapping === null) throw conflict("NOT_IN_REVIEW");

  // Counted before the shop's data is read: an undo that ends after this makes the start a 409.
  const undoneBefore = await undoneCount(userId);
  const result = runStage(state, await loadContext(userId));
  const stage = summarize(result, state.changes);
  const save = { revision: state.revision, staged: { source: sourceMeta(state.table), stage }, rows: flatten(result) };

  if (stage.blockers.blocked) {
    // The owner sees the new problems: the fresh result replaces the stored one, and the import stays in review.
    const revision = await saveStage(userId, importId, save);
    throw new ImportHttpError(409, "BLOCKED", "The import still has problems to fix.", { blockers: stage.blockers, revision });
  }
  if (result.customers.length === 0) throw conflict("NOTHING_TO_IMPORT");

  const revision = await startCommit(userId, importId, save, undoneBefore);
  return {
    status: "COMMITTING",
    revision,
    total: { customers: result.counts.customers, pledges: result.counts.pledges, items: result.counts.items },
  };
}

/**
 * The next chunk. A chunk that fails rolls back whole; the import is then
 * marked FAILED with a fixed message, and Resume continues from the first row
 * that has no record.
 */
export async function runChunk(userId: string, importId: string, size?: { pledges: number; customers: number }): Promise<ChunkResult> {
  const found = await loadCommitImport(userId, importId);
  if (!found) throw notFound();
  if (found.status !== "COMMITTING" && found.status !== "COMMITTED") throw conflict("NOT_COMMITTING");
  try {
    return await commitChunk(userId, importId, size);
  } catch (err) {
    if (err instanceof ImportHttpError) throw err;
    const reason = failureCodeOf(err);
    // Error class name only: a message could carry query context.
    console.error("[import/commit.chunk] failed:", reason, err instanceof Error ? err.name : "unknown");
    await failCommit(userId, importId, failureMessageOf(err));
    throw new ImportHttpError(500, "COMMIT_FAILED", "The import stopped. Nothing was lost.", { reason });
  }
}

export async function resume(userId: string, importId: string): Promise<{ status: "COMMITTING" }> {
  const found = await loadCommitImport(userId, importId);
  if (!found) throw notFound();
  if (found.status !== "FAILED") throw conflict("NOT_FAILED");
  await resumeCommit(userId, importId);
  return { status: "COMMITTING" };
}

export async function undo(userId: string, importId: string): Promise<{ status: "UNDONE"; removed: UndoResult }> {
  const found = await loadCommitImport(userId, importId);
  if (!found) throw notFound();
  if (found.status !== "COMMITTED" && found.status !== "FAILED") throw conflict("NOT_UNDOABLE");
  return { status: "UNDONE", removed: await undoImport(userId, importId) };
}
