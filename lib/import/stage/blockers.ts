// lib/import/stage/blockers.ts
//
// What keeps a staged import from being committed. Phases 4-6 decide "can the
// owner continue?" with this function and nothing else, so a new kind of
// blocker is added here once.
//
// Blocking: errors, "Needs your check" issues, open file-wide questions, open
// review-table lines and row questions (all counted in `openSteps`), and
// unplaced items. Pure, and only valid for a result straight from a fresh
// `stageImport` run (see docs/import-notes.md).

import type { ImportIssue } from "../types";
import type { StageResult } from "./types";

export type ImportBlockers = {
  blocked: boolean;
  /** Issues of kind "error", on customers, pledges, items and unplaced items. */
  errors: number;
  /** Issues of kind "check" ("Needs your check"). One per pledge, not per row. */
  checks: number;
  /** Open file-wide questions and review tables (one each) plus row questions. */
  openSteps: number;
  /** Item rows that belong to no pledge yet. */
  unplacedItems: number;
};

function allIssues(result: StageResult): ImportIssue[] {
  return [
    ...result.customers.flatMap((customer) => customer.issues),
    ...result.pledges.flatMap((pledge) => [...pledge.issues, ...pledge.items.flatMap((item) => item.issues)]),
    ...result.unplacedItems.flatMap((item) => item.issues),
  ];
}

export function getImportBlockers(result: StageResult): ImportBlockers {
  const issues = allIssues(result);
  const errors = issues.filter((issue) => issue.kind === "error").length;
  const checks = issues.filter((issue) => issue.kind === "check").length;
  const rowQuestions = issues.filter((issue) => issue.kind === "question").length;
  const openSteps = result.openQuestions.length + rowQuestions;
  const unplacedItems = result.unplacedItems.length;
  return { blocked: errors + checks + openSteps + unplacedItems > 0, errors, checks, openSteps, unplacedItems };
}
