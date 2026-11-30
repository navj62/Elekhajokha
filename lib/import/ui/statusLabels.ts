// lib/import/ui/statusLabels.ts
//
// How an import's status reads on the list and in headers. Tones are the
// existing StatusBadge tones (components/ui/DataTable.tsx), so colours come
// from the design tokens; the word always says the status, never colour alone.

import type { ImportStatus } from "./types";

export type ImportBadgeTone = "active" | "released" | "sold" | "watch" | "at-risk" | "critical" | "unknown";

export const IMPORT_STATUS_LABELS: Readonly<Record<ImportStatus, { label: string; tone: ImportBadgeTone }>> = {
  UPLOADED: { label: "Choose columns", tone: "watch" },
  MAPPED: { label: "Choose columns", tone: "watch" },
  IN_REVIEW: { label: "In review", tone: "watch" },
  COMMITTING: { label: "Importing", tone: "at-risk" },
  FAILED: { label: "Stopped", tone: "critical" },
  COMMITTED: { label: "Imported", tone: "active" },
  UNDONE: { label: "Undone", tone: "released" },
  DISCARDED: { label: "Discarded", tone: "unknown" },
};

/** The list's main action for an import: continue an unfinished one, or see its summary. */
export function listAction(status: ImportStatus): { label: string } | null {
  switch (status) {
    case "UPLOADED":
    case "MAPPED":
    case "IN_REVIEW":
      return { label: "Continue" };
    case "COMMITTING":
      return { label: "Continue import" };
    case "FAILED":
      return { label: "Resume or undo" };
    case "COMMITTED":
    case "UNDONE":
      return { label: "View summary" };
    default:
      return null;
  }
}
