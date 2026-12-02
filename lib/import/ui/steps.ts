// lib/import/ui/steps.ts
//
// Which screen of an import to show. The import's status decides; `?step=` in
// the URL is only a wish, honoured when the status allows that step and
// otherwise replaced by the right one (never trusted on its own).
//
// Order in review (owner decision A5, 2026-12-02): Columns → Questions →
// Item types → Preview. The Preview opens only once the Item types step has
// nothing open (no type, metal or purity line); an owner already in the
// Preview stays there when a row change opens a purity line (A11).

import type { ImportStatus, StageSummary } from "./types";

export type Step = "mapping" | "questions" | "itemTypes" | "preview" | "commit" | "summary";

export const STEP_LABELS: Readonly<Record<Step, string>> = {
  mapping: "Columns",
  questions: "Questions",
  itemTypes: "Item types",
  preview: "Preview",
  commit: "Import",
  summary: "Summary",
};

/** The note under the step buttons while the Preview waits for the item types. */
export const PREVIEW_LOCKED_TEXT = "Preview opens once the item types are settled.";

/** The file has items, so it has an Item types step (never for a customers-only file). */
export function hasItemTypesStep(stage: StageSummary | null): boolean {
  if (stage === null || stage.layout === "CUSTOMERS_ONLY") return false;
  return stage.counts.items + stage.counts.unplacedItems > 0;
}

/** Something on the Item types step is still open: a type, a metal or a purity. */
export const itemTypesOpen = (stage: StageSummary | null): boolean => stage?.openQuestions.some((q) => q.kind === "ITEM_SETUP") ?? false;

/** File-wide questions for the Questions step: everything open except the Item types step. */
export const plainQuestions = (stage: StageSummary | null) => stage?.openQuestions.filter((q) => q.kind !== "ITEM_SETUP") ?? [];

/** Steps the owner may open for an import in this status. Empty when the import is gone. */
export function allowedSteps(status: ImportStatus, stage: StageSummary | null = null): Step[] {
  switch (status) {
    case "UPLOADED":
    case "MAPPED":
      return ["mapping"];
    case "IN_REVIEW":
      return ["mapping", "questions", ...(hasItemTypesStep(stage) ? (["itemTypes"] as Step[]) : []), "preview"];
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
  if (status === "IN_REVIEW") {
    if (plainQuestions(stage).length > 0) return "questions";
    if (itemTypesOpen(stage)) return "itemTypes";
    return "preview";
  }
  return allowedSteps(status, stage)[0] ?? null;
}

const STEPS: readonly string[] = ["mapping", "questions", "itemTypes", "preview", "commit", "summary"];
export const isStep = (value: unknown): value is Step => typeof value === "string" && STEPS.includes(value);

/**
 * Whether a step can be opened now. The Preview waits while the item types
 * are open, unless the owner is already in it (`inPreview`: kept by the page
 * for this visit only, so a reload lands on the Item types step).
 */
export function canOpen(step: Step, status: ImportStatus, stage: StageSummary | null, inPreview = false): boolean {
  if (!allowedSteps(status, stage).includes(step)) return false;
  return !(step === "preview" && itemTypesOpen(stage) && !inPreview);
}

/** The step to show: the requested one if it can be opened now, else the default. */
export function resolveStep(
  status: ImportStatus,
  stage: StageSummary | null,
  requested: string | null | undefined,
  inPreview = false,
): Step | null {
  if (isStep(requested) && canOpen(requested, status, stage, inPreview)) return requested;
  return defaultStep(status, stage);
}
