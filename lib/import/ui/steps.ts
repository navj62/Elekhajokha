// lib/import/ui/steps.ts
//
// Which screen of an import to show. The import's status decides; `?step=` in
// the URL is only a wish, honoured when the status allows that step and
// otherwise replaced by the right one (never trusted on its own).

import type { ImportStatus, StageSummary } from "./types";

export type Step = "mapping" | "questions" | "preview" | "commit" | "summary";

export const STEP_LABELS: Readonly<Record<Step, string>> = {
  mapping: "Columns",
  questions: "Questions",
  preview: "Preview",
  commit: "Import",
  summary: "Summary",
};

/** Steps the owner may open for an import in this status. Empty when the import is gone. */
export function allowedSteps(status: ImportStatus): Step[] {
  switch (status) {
    case "UPLOADED":
    case "MAPPED":
      return ["mapping"];
    case "IN_REVIEW":
      return ["mapping", "questions", "preview"];
    case "COMMITTING":
    case "FAILED":
      return ["commit"];
    case "COMMITTED":
    case "UNDONE":
      return ["summary"];
    default:
      return [];
  }
}

/** The step to open when nothing (or nothing valid) was asked for. */
export function defaultStep(status: ImportStatus, stage: StageSummary | null): Step | null {
  if (status === "IN_REVIEW") return (stage?.openQuestions.length ?? 0) > 0 ? "questions" : "preview";
  return allowedSteps(status)[0] ?? null;
}

const STEPS: readonly string[] = ["mapping", "questions", "preview", "commit", "summary"];
export const isStep = (value: unknown): value is Step => typeof value === "string" && STEPS.includes(value);

/** The step to show: the requested one if this status allows it, else the default. */
export function resolveStep(status: ImportStatus, stage: StageSummary | null, requested: string | null | undefined): Step | null {
  if (isStep(requested) && allowedSteps(status).includes(requested)) return requested;
  return defaultStep(status, stage);
}
