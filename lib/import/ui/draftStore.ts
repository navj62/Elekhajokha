// lib/import/ui/draftStore.ts
//
// The Item types step's unsaved choices, kept in this tab's sessionStorage
// (owner decision O1, 2026-12-23) so they are restored when the owner comes
// back to the step, however he left it (step buttons, back link, reload).
//
// - Only the choices are kept: line keys and answers (type choice, metal,
//   purity as typed). Never row data or anything else from the file.
// - One entry per import, stamped with the import's revision. Restored only
//   when the revision is the one the step's lines were read at; otherwise
//   dropped, and the step says so (the import changed meanwhile, e.g. in
//   another tab, so the lines the choices were made on may be gone).
// - Every storage access is in a try/catch: when storage is blocked, full or
//   holds something unreadable, the step works as it did without it.
// - Cleared after a successful Save (only what was sent), Discard, import
//   start and undo; never after a failure or a 409.
//
// Keys are read and written as own keys only (lib/import/ownKey.ts). Pure
// apart from the storage it is given; client-safe.

import type { ApiResult } from "./api";
import type { AnswersPatchBody } from "./bodies";
import { type Drafts, type LineChoice, draftsAfterSave, isEmptyDrafts } from "./itemTypeDrafts";
import type { StageResponse } from "./types";

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const DRAFT_TEXTS = {
  restored: "Unsaved choices restored.",
  cleared: "Your unsaved choices were cleared because the import changed.",
} as const;

const VERSION = 1;
const keyOf = (importId: string) => `importDraft:itemTypes:${importId}`;

/** This tab's sessionStorage, or null where there is none (server, blocked by the browser). */
export function browserStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export type StoredDrafts =
  /** Nothing stored for this import. */
  | { kind: "none" }
  /** Stored at the revision the lines were read at. */
  | { kind: "restored"; drafts: Drafts }
  /** Stored at another revision: to be dropped, and the owner told. */
  | { kind: "stale" }
  /** Unreadable: to be dropped without a word. */
  | { kind: "invalid" };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function choiceOf(value: unknown): LineChoice | null {
  if (!isRecord(value)) return null;
  if (value.mode === "EXISTING" && (value.label === null || typeof value.label === "string")) return { mode: "EXISTING", label: value.label };
  if (value.mode === "NEW" && typeof value.name === "string") return { mode: "NEW", name: value.name };
  return null;
}

/** A map whose every value passes `read`, rebuilt from its own entries; null when any value does not. */
function mapOf<T>(value: unknown, read: (entry: unknown) => T | null): Record<string, T> | null {
  if (!isRecord(value)) return null;
  const entries: [string, T][] = [];
  for (const [key, entry] of Object.entries(value)) {
    const parsed = read(entry);
    if (parsed === null) return null;
    entries.push([key, parsed]);
  }
  return Object.fromEntries(entries) as Record<string, T>;
}

/** Reads the stored choices of an import. Reads only: never writes or removes (the caller does, in an effect). */
export function readStoredDrafts(storage: DraftStorage | null, importId: string, revision: number): StoredDrafts {
  let text: string | null;
  try {
    text = storage?.getItem(keyOf(importId)) ?? null;
  } catch {
    return { kind: "none" };
  }
  if (text === null) return { kind: "none" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  if (!isRecord(value) || value.v !== VERSION || typeof value.revision !== "number") return { kind: "invalid" };
  const types = mapOf(value.types, choiceOf);
  const metals = mapOf(value.metals, (entry) => (entry === "GOLD" || entry === "SILVER" ? entry : null));
  const purity = mapOf(value.purity, (entry) => (typeof entry === "string" ? entry : null));
  if (types === null || metals === null || purity === null) return { kind: "invalid" };
  if (value.revision !== revision) return { kind: "stale" };
  return { kind: "restored", drafts: { types, metals, purity } };
}

const entryOf = (revision: number, drafts: Drafts) => JSON.stringify({ v: VERSION, revision, types: drafts.types, metals: drafts.metals, purity: drafts.purity });

/** Whether these choices, at this revision, are what the tab holds: false when storage is blocked, full or gone. */
export function draftsAreStored(storage: DraftStorage | null, importId: string, revision: number, drafts: Drafts): boolean {
  try {
    return storage?.getItem(keyOf(importId)) === entryOf(revision, drafts);
  } catch {
    return false;
  }
}

/** Stores the choices at a revision; no choices at all removes the entry. Failures are ignored. */
export function writeStoredDrafts(storage: DraftStorage | null, importId: string, revision: number, drafts: Drafts): void {
  try {
    if (isEmptyDrafts(drafts)) storage?.removeItem(keyOf(importId));
    else storage?.setItem(keyOf(importId), entryOf(revision, drafts));
  } catch {
    // Blocked or full: the step keeps working with its choices on screen only.
  }
}

/** Removes the import's stored choices (after Discard, import start, undo). Failures are ignored. */
export function clearStoredDrafts(storage: DraftStorage | null, importId: string): void {
  try {
    storage?.removeItem(keyOf(importId));
  } catch {
    // Nothing to do: the entry is dropped as stale when the import is next read.
  }
}

/**
 * What the step does with the stored choices when its lines first arrive, read at `revision` (call it
 * from an effect, never from a state initializer: it removes a stale or unreadable entry). Same revision:
 * the choices come back, with the "restored" note. Another revision (e.g. another tab changed the import):
 * the entry is dropped, with the "cleared" note. Nothing stored, or nothing readable: nothing to say.
 */
export function restoreStoredDrafts(
  storage: DraftStorage | null,
  importId: string,
  revision: number,
): { drafts: Drafts | null; note: keyof typeof DRAFT_TEXTS | null } {
  const stored = readStoredDrafts(storage, importId, revision);
  if (stored.kind === "restored") return { drafts: stored.drafts, note: "restored" };
  if (stored.kind === "none") return { drafts: null, note: null };
  clearStoredDrafts(storage, importId);
  return { drafts: null, note: stored.kind === "stale" ? "cleared" : null };
}

/**
 * After the reply to a Save: on success, what was sent leaves the drafts and the rest (an unfinished
 * choice) is stored again under the reply's new revision; returns the drafts to show and that revision. On
 * any failure, a 409 included, nothing is touched and null is returned: the choices stay as they were.
 */
export function settleSave(
  storage: DraftStorage | null,
  importId: string,
  drafts: Drafts,
  sent: AnswersPatchBody,
  reply: ApiResult<StageResponse>,
): { drafts: Drafts; revision: number } | null {
  if (!reply.ok) return null;
  const next = draftsAfterSave(drafts, sent);
  writeStoredDrafts(storage, importId, reply.data.revision, next);
  return { drafts: next, revision: reply.data.revision };
}

