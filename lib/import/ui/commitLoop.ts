// lib/import/ui/commitLoop.ts
//
// Drives the chunked commit from the browser: calls the chunk route until the
// import is done. A chunk is all-or-nothing on the server and the route is
// safe to call twice, so a call whose reply was lost can simply be made again.
//
// - A network failure or a 5xx without a stored failure: the same call is made
//   again, up to 3 times, after 1 s, 2 s and 4 s; then the loop stops as
//   "interrupted" and the owner gets "Continue import".
// - COMMIT_FAILED: the server stored the failure and set FAILED; the loop stops
//   and the screen shows the stored message with Resume (and Undo).
// - 409 NOT_COMMITTING: the import is no longer committing (finished or
//   stopped elsewhere): the screen reads it again.

import type { ApiFailure, ApiResult } from "./api";
import type { ChunkReply, CommitCounts, CommitProgress } from "./types";

export const RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000];

export type CommitLoopOutcome =
  | { kind: "done"; counts: CommitCounts | null }
  | { kind: "failed"; failure: ApiFailure }
  | { kind: "interrupted"; failure: ApiFailure }
  | { kind: "stateChanged"; failure: ApiFailure }
  | { kind: "stopped" };

export type CommitLoopDeps = {
  chunk: () => Promise<ApiResult<ChunkReply>>;
  sleep: (ms: number) => Promise<void>;
  onProgress: (progress: CommitProgress) => void;
  /** Checked before every call: true stops the loop (page left, component gone). */
  shouldStop?: () => boolean;
};

/** A failure worth calling the same chunk again for. */
export const isRetryable = (failure: ApiFailure): boolean =>
  failure.code !== "COMMIT_FAILED" && (failure.status === 0 || failure.status >= 500);

export async function runCommitLoop(deps: CommitLoopDeps): Promise<CommitLoopOutcome> {
  let retries = 0;
  for (;;) {
    if (deps.shouldStop?.()) return { kind: "stopped" };
    const result = await deps.chunk();
    if (result.ok) {
      retries = 0;
      deps.onProgress(result.data.progress);
      if (result.data.done) return { kind: "done", counts: result.data.counts ?? null };
      continue;
    }
    if (result.code === "COMMIT_FAILED") return { kind: "failed", failure: result };
    if (result.code === "NOT_COMMITTING") return { kind: "stateChanged", failure: result };
    if (isRetryable(result) && retries < RETRY_DELAYS_MS.length) {
      const delay = RETRY_DELAYS_MS[retries] ?? 0;
      retries += 1;
      await deps.sleep(delay);
      continue;
    }
    return { kind: "interrupted", failure: result };
  }
}

/** Pledges and customers written so far, as a whole percent (0 when there is nothing to count yet). */
export function progressPercent(progress: CommitProgress | null): number {
  if (!progress) return 0;
  const total = progress.pledges.total + progress.customers.total;
  if (total <= 0) return 0;
  const done = Math.min(progress.pledges.done, progress.pledges.total) + Math.min(progress.customers.done, progress.customers.total);
  return Math.max(0, Math.min(100, Math.floor((done * 100) / total)));
}
