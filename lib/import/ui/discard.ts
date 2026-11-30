// lib/import/ui/discard.ts
//
// Discarding an import the owner no longer wants (DELETE /api/import/[id]).
// Offered only for the statuses that route accepts; the server still decides.
// Texts are the owner's (Phase 5 follow-up); every one is also listed in
// docs/import-ui-texts.md.

import type { ApiResult } from "./api";
import { messageFor } from "./messages";
import type { ImportStatus } from "./types";

/** The statuses DELETE /api/import/[id] accepts: the server's OPEN_STATUSES (lib/import/review/store.ts). */
export const DISCARDABLE_STATUSES: readonly ImportStatus[] = ["UPLOADED", "MAPPED", "IN_REVIEW"];

/** Whether Discard is offered for an import in this status. */
export function canDiscard(status: ImportStatus): boolean {
  return DISCARDABLE_STATUSES.includes(status);
}

export const DISCARD_TEXTS = {
  button: "Discard",
  title: "Discard this import?",
  body: "Its uploaded data and your answers are deleted. Nothing has been added to your customers or loans.",
  keep: "Keep the import",
  confirm: "Discard import",
  running: "Discarding…",
  done: "Import discarded.",
} as const;

export type DiscardOutcome =
  | { kind: "done" }
  /** Refused or failed: the message to show, and whether the import has moved on (so the screen re-reads it). */
  | { kind: "refused"; message: string; refresh: boolean };

/** What the screen does with the reply. The server's own text is shown whenever it sends one (messageFor). */
export function discardOutcome(result: ApiResult<unknown>): DiscardOutcome {
  if (result.ok) return { kind: "done" };
  // 409: it started importing (or finished) meanwhile. 404: discarded elsewhere, or never this shop's.
  const refresh = result.status === 409 || result.status === 404;
  return { kind: "refused", message: messageFor(result), refresh };
}
