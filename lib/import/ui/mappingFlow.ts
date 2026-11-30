// lib/import/ui/mappingFlow.ts
//
// The mapping screen's load decision and its "answers will be asked again"
// warning. Owner rule: opening or refreshing the screen never triggers a second
// AI call. A stored proposal is always used as it is; the screen asks for a
// proposal only when none is stored. While another request still waits for
// the AI (409 MAPPING_IN_PROGRESS) the screen polls the read route.

import { COLUMN_VALUE_ANSWERS } from "../review/schemas";
import { FIELD_KEYS } from "../ai/fields";
import type { ColumnMapping, FileAnswers, ImportRead, MappingConfirmBody } from "./types";

export type MappingLoad = "USE_STORED" | "PROPOSE" | "NOT_MAPPABLE";

export function mappingAction(read: Pick<ImportRead, "status" | "mappingSource">): MappingLoad {
  if (read.status === "IN_REVIEW") return "USE_STORED";
  if (read.status !== "UPLOADED" && read.status !== "MAPPED") return "NOT_MAPPABLE";
  return read.mappingSource !== null ? "USE_STORED" : "PROPOSE";
}

/** Poll every 2 s while the first request waits for the AI; give up after 100 s (longer than any request lives). */
export const MAPPING_POLL_MS = 2_000;
export const MAPPING_POLL_MAX_MS = 100_000;

export type WaitStep = "USE_STORED" | "WAIT" | "PROPOSE";

/** After a MAPPING_IN_PROGRESS reply: what to do on each poll of the read route. */
export function waitStep(read: Pick<ImportRead, "status" | "mappingSource">, elapsedMs: number): WaitStep {
  if (mappingAction(read) === "USE_STORED") return "USE_STORED";
  return elapsedMs >= MAPPING_POLL_MAX_MS ? "PROPOSE" : "WAIT";
}

/** A confirm body differs from the confirmed mapping (layout, or the column of any field). */
export function mappingChanged(current: ColumnMapping | null, next: MappingConfirmBody): boolean {
  if (current === null) return true;
  if (current.layout !== next.layout) return true;
  return FIELD_KEYS.some((field) => (current.fields[field]?.column ?? null) !== (next.fields[field] ?? null));
}

const PER_SUBJECT = new Set<string>(["weightUnits", "statusValues", "dateOrder"]);

/**
 * How many stored answers a changed mapping clears (they are asked again):
 * the answers about a column's values (COLUMN_VALUE_ANSWERS, the server's own
 * list). A per-subject answer counts once per subject. Zero when the mapping
 * was never confirmed or is unchanged.
 */
export function answersLostByMappingChange(
  stored: FileAnswers,
  current: ColumnMapping | null,
  mappingConfirmed: boolean,
  next: MappingConfirmBody,
): number {
  if (!mappingConfirmed || !mappingChanged(current, next)) return 0;
  let count = 0;
  const answers = stored as Record<string, unknown>;
  for (const name of COLUMN_VALUE_ANSWERS) {
    const value = answers[name];
    if (value === undefined || value === null) continue;
    if (PER_SUBJECT.has(name) && typeof value === "object") {
      count += Object.values(value as Record<string, unknown>).filter((entry) => entry !== undefined && entry !== null).length;
    } else count += 1;
  }
  return count;
}
