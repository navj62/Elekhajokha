// lib/import/ui/answerOptions.ts
//
// Turns the owner's choice on a question into the request body the server
// expects. Options are matched against the staging engine's own labels
// (lib/import/stage/options.ts), never by position alone, so a reordered or
// conditional option can never send the wrong answer. Nothing here picks an
// answer for the owner: every builder needs an explicit choice.

import type { DuplicatePersonRow, FileQuestion, ItemSetupRow, Metal, PurityAnswer } from "../stage/types";
import {
  ADDRESS_OPTIONS,
  COMPOUNDING_OPTIONS,
  DATE_ORDER_OPTIONS,
  DURATION_OPTIONS,
  GROUP_ITEMS_OPTIONS,
  HEAVY_GOLD_OPTIONS,
  INVALID_MOBILE_OPTIONS,
  LAYOUT_OPTIONS,
  PURITY_OPTIONS,
  PURITY_QUESTION_OPTIONS,
  RATE_UNIT_OPTIONS,
  REGION_OPTIONS,
  SINGLE_WEIGHT_OPTIONS,
  STATUS_OPTIONS,
  TOLA_OPTIONS,
  WEIGHT_UNIT_OPTIONS,
  isDurationPeriodsOption,
} from "../stage/options";
import type { AnswersPatchBody, RowAnswerBody } from "./bodies";
import type { FileAnswers, ImportIssue } from "./types";

/** Same rule as the server's `decimal` (lib/import/review/schemas.ts). Checked as text: never parsed. */
export const DECIMAL_TEXT = /^\d{1,6}(\.\d{1,4})?$/;
export const isDecimalText = (text: string): boolean => DECIMAL_TEXT.test(text.trim());

/** A value the owner must type before an option can be sent. */
export type ValueNeed =
  | { kind: "text"; max: number; label: string }
  | { kind: "decimal"; label: string }
  | { kind: "purityDefault" };

export type TypedValues = { text?: string; gold?: string; silver?: string };

const at = (options: readonly string[], label: string) => options.indexOf(label);

/** The options to show for a file-wide question. MISSING_RATE has none: the owner types the rate. */
export function optionsOf(question: FileQuestion): string[] {
  return question.options ?? [];
}

/** Whether a chosen option needs a typed value first, and of what kind. */
export function valueNeededFor(question: FileQuestion, option: string | null): ValueNeed | null {
  switch (question.kind) {
    case "MISSING_RATE":
      return { kind: "decimal", label: "Interest rate (% per year)" };
    case "REGION":
      return option === REGION_OPTIONS[0] ? { kind: "text", max: 200, label: "Region for all customers" } : null;
    case "ADDRESS":
      return option === ADDRESS_OPTIONS[1] ? { kind: "text", max: 500, label: "Address for all customers" } : null;
    case "PURITY":
      return option === PURITY_OPTIONS[0] ? { kind: "purityDefault" } : null;
    default:
      return null;
  }
}

/** Checks the typed values for an option. Returns an owner-facing problem, or null when they can be sent. */
export function typedValueProblem(need: ValueNeed | null, values: TypedValues): string | null {
  if (need === null) return null;
  if (need.kind === "text") {
    const text = (values.text ?? "").trim();
    if (text === "") return "Type a value first.";
    if (text.length > need.max) return `At most ${need.max} characters.`;
    return null;
  }
  if (need.kind === "decimal") {
    return isDecimalText(values.text ?? "") ? null : "Type a number, for example 24 or 18.5.";
  }
  const gold = values.gold ?? "";
  const silver = values.silver ?? "";
  if (!isDecimalText(gold) || !isDecimalText(silver)) return "Type a purity for gold and for silver, for example 91.6 and 80.";
  return null;
}

const COMPOUNDING_VALUES = [
  // The duration is required by the API even without compounding; the interest
  // engine ignores it for simple interest. MONTHLY is what the new-pledge form sends.
  { allowCompounding: false, compoundingDuration: "MONTHLY" },
  { allowCompounding: true, compoundingDuration: "MONTHLY" },
  { allowCompounding: true, compoundingDuration: "HALFYEARLY" },
  { allowCompounding: true, compoundingDuration: "YEARLY" },
] as const;

/**
 * The answers patch for one file-wide question and the owner's chosen option.
 * Null when the option is not one this question offers, or a typed value is
 * missing or not valid. ITEM_SETUP and DUPLICATE_PEOPLE use their own builders.
 */
export function buildFileAnswer(question: FileQuestion, option: string | null, values: TypedValues = {}): AnswersPatchBody | null {
  const need = valueNeededFor(question, option);
  if (typedValueProblem(need, values) !== null) return null;
  const text = (values.text ?? "").trim();
  const subject = question.subject ?? "";

  if (question.kind === "MISSING_RATE") return { interestRate: text };
  if (option === null || !optionsOf(question).includes(option)) return null;

  switch (question.kind) {
    case "LAYOUT": {
      const layouts = ["ROW_PER_PLEDGE", "ROW_PER_ITEM", "CUSTOMERS_ONLY"] as const;
      const layout = layouts[at(LAYOUT_OPTIONS, option)];
      return layout ? { layout } : null;
    }
    case "REGION": {
      const i = at(REGION_OPTIONS, option);
      if (i === 0) return { region: { mode: "ONE", value: text } };
      if (i === 1) return { region: { mode: "FROM_ADDRESS" } };
      if (i === 2) return { region: { mode: "FULL_ADDRESS" } };
      return null;
    }
    case "ADDRESS": {
      const i = at(ADDRESS_OPTIONS, option);
      if (i === 0) return { address: { mode: "USE_REGION" } };
      if (i === 1) return { address: { mode: "ONE", value: text } };
      return null;
    }
    case "INVALID_MOBILES": {
      const i = at(INVALID_MOBILE_OPTIONS, option);
      return i < 0 ? null : { invalidMobiles: i === 0 };
    }
    case "DATE_ORDER": {
      const order = (["DMY", "MDY"] as const)[at(DATE_ORDER_OPTIONS, option)];
      if (!order || (subject !== "pledgeDate" && subject !== "releaseDate")) return null;
      return { dateOrder: { [subject]: order } };
    }
    case "RATE_UNIT": {
      const unit = (["MONTHLY", "YEARLY"] as const)[at(RATE_UNIT_OPTIONS, option)];
      return unit ? { rateUnit: unit } : null;
    }
    case "COMPOUNDING": {
      const value = COMPOUNDING_VALUES[at(COMPOUNDING_OPTIONS, option)];
      return value ? { compounding: { ...value } } : null;
    }
    case "STATUS_VALUE": {
      const status = (["ACTIVE", "RELEASED", "SOLD"] as const)[at(STATUS_OPTIONS, option)];
      return status && subject !== "" ? { statusValues: { [subject]: status } } : null;
    }
    case "DURATION": {
      if (isDurationPeriodsOption(option)) return { duration: "PERIODS" };
      const mode = (["DAYS", "MONTHS", "SKIP"] as const)[at(DURATION_OPTIONS, option)];
      return mode ? { duration: mode } : null;
    }
    case "GROUP_ITEMS": {
      const i = at(GROUP_ITEMS_OPTIONS, option);
      return i < 0 ? null : { groupItemRows: i === 0 };
    }
    case "TOLA": {
      const i = at(TOLA_OPTIONS, option);
      if (i === 0) return { tola: { mode: "CONVERT", gramsPerTola: "11.664" } };
      if (i === 1) return { tola: { mode: "CONVERT", gramsPerTola: "10" } };
      if (i === 2) return { tola: { mode: "MANUAL" } };
      return null;
    }
    case "WEIGHT_UNIT": {
      const unit = (["g", "kg", "mg"] as const)[at(WEIGHT_UNIT_OPTIONS, option)];
      return unit && subject !== "" ? { weightUnits: { [subject]: unit } } : null;
    }
    case "SINGLE_WEIGHT": {
      const i = at(SINGLE_WEIGHT_OPTIONS, option);
      return i < 0 ? null : { singleWeight: i === 0 };
    }
    case "PURITY": {
      const i = at(PURITY_OPTIONS, option);
      if (i === 0) return { purity: { mode: "DEFAULT", gold: (values.gold ?? "").trim(), silver: (values.silver ?? "").trim() } };
      // Per type and metal: the pairs are then asked in the Item setup table.
      if (i === 1) return { purity: { mode: "TABLE", rows: [] } };
      return null;
    }
    default:
      return null;
  }
}

// ─── Item setup table ────────────────────────────────────────────────────────

export const MAX_TYPE_LABEL = 50;

export type ItemTypeChoice = { action: "MAP"; label: string } | { action: "CREATE"; label: string };
export type ItemSetupDraft = { type?: ItemTypeChoice; metal?: Metal };
export type PurityDraft = Record<string, string>; // key: purityKey(itemType, metal) → purity text

export const purityKey = (itemType: string, metal: Metal): string => `${itemType}\u0000${metal}`;

/**
 * Initial drafts for the Item setup table. Owner rule: nothing is pre-selected
 * except the documented type hint (`suggestedType`, e.g. tops → Earrings).
 */
export function initialItemSetupDrafts(rows: readonly ItemSetupRow[]): Record<string, ItemSetupDraft> {
  const drafts: Record<string, ItemSetupDraft> = {};
  for (const row of rows) {
    if (row.needsType && row.suggestedType) drafts[row.key] = { type: { action: "MAP", label: row.suggestedType } };
  }
  return drafts;
}

/** A CREATE choice can only use the item text when it fits the catalogue's 50-character limit. */
export const canCreateType = (text: string): boolean => text.trim().length > 0 && text.trim().length <= MAX_TYPE_LABEL;

/**
 * The answers patch for the Item setup table: only lines the owner filled in.
 * Purity rows are merged into the stored TABLE answer (same type and metal
 * replaced), because the purity answer is replaced whole on the server.
 */
export function buildItemSetupPatch(
  rows: readonly ItemSetupRow[],
  drafts: Readonly<Record<string, ItemSetupDraft>>,
  purityRows: readonly { itemType: string; metal: Metal }[],
  purityDrafts: Readonly<PurityDraft>,
  stored: FileAnswers,
): { patch: AnswersPatchBody; filled: number } | { problem: string } {
  const itemTypes: Record<string, ItemTypeChoice> = {};
  const metalByType: Record<string, Metal> = {};
  let filled = 0;
  for (const row of rows) {
    const draft = drafts[row.key];
    if (row.needsType && draft?.type) {
      const label = draft.type.label.trim();
      if (label === "" || label.length > MAX_TYPE_LABEL) return { problem: `Item type names can be at most ${MAX_TYPE_LABEL} characters.` };
      itemTypes[row.key] = { action: draft.type.action, label };
      filled += 1;
    }
    if (row.needsMetal && draft?.metal) {
      metalByType[row.key] = draft.metal;
      filled += 1;
    }
  }

  const typed = purityRows
    .map((pair) => ({ ...pair, purity: (purityDrafts[purityKey(pair.itemType, pair.metal)] ?? "").trim() }))
    .filter((pair) => pair.purity !== "");
  if (typed.some((pair) => !isDecimalText(pair.purity))) return { problem: "Type each purity as a number, for example 91.6." };

  const patch: AnswersPatchBody = {};
  if (Object.keys(itemTypes).length > 0) patch.itemTypes = itemTypes;
  if (Object.keys(metalByType).length > 0) patch.metalByType = metalByType;
  if (typed.length > 0) {
    const before: PurityAnswer | undefined = stored.purity;
    const kept = before?.mode === "TABLE" ? before.rows.filter((row) => !typed.some((t) => t.itemType === row.itemType && t.metal === row.metal)) : [];
    patch.purity = { mode: "TABLE", rows: [...kept.map((row) => ({ ...row })), ...typed] };
    filled += typed.length;
  }
  return { patch, filled };
}

// ─── Possible duplicate people table ────────────────────────────────────────

export type PersonDraft = { same: boolean } | { link: string } | { create: true };

export const isExistingLine = (row: DuplicatePersonRow): boolean => row.differs === "existing";

/** The answers patch for the Possible duplicate people table: only lines the owner decided. */
export function buildPeoplePatch(
  rows: readonly DuplicatePersonRow[],
  drafts: Readonly<Record<string, PersonDraft>>,
): { patch: AnswersPatchBody; filled: number } {
  const samePerson: Record<string, boolean> = {};
  const existingCustomers: Record<string, { action: "LINK"; customerId: string } | { action: "CREATE" }> = {};
  for (const row of rows) {
    const draft = drafts[row.subject];
    if (!draft) continue;
    if (isExistingLine(row)) {
      if ("link" in draft && row.existing?.some((entry) => entry.customerId === draft.link)) {
        existingCustomers[row.subject] = { action: "LINK", customerId: draft.link };
      } else if ("create" in draft) existingCustomers[row.subject] = { action: "CREATE" };
    } else if ("same" in draft) samePerson[row.subject] = draft.same;
  }
  const patch: AnswersPatchBody = {};
  if (Object.keys(samePerson).length > 0) patch.samePerson = samePerson;
  if (Object.keys(existingCustomers).length > 0) patch.existingCustomers = existingCustomers;
  return { patch, filled: Object.keys(samePerson).length + Object.keys(existingCustomers).length };
}

/** Lines the bulk action would set: same/different lines the owner has not decided yet. Never link lines. */
export function bulkTargets(rows: readonly DuplicatePersonRow[], drafts: Readonly<Record<string, PersonDraft>>): DuplicatePersonRow[] {
  return rows.filter((row) => !isExistingLine(row) && drafts[row.subject] === undefined);
}

/** Fills only the bulk targets with the owner's explicit choice. Nothing is saved here. */
export function bulkFill(
  rows: readonly DuplicatePersonRow[],
  drafts: Readonly<Record<string, PersonDraft>>,
  same: boolean,
): { drafts: Record<string, PersonDraft>; count: number } {
  const next: Record<string, PersonDraft> = { ...drafts };
  const targets = bulkTargets(rows, drafts);
  for (const row of targets) next[row.subject] = { same };
  return { drafts: next, count: targets.length };
}

// ─── Row questions ───────────────────────────────────────────────────────────

export type RowQuestionAction = { send: RowAnswerBody } | { editField: "item.grossWeight" } | null;

/**
 * What the owner's choice on a row question does. Heavy gold: "Yes, it is in
 * grams" is an answer; "No, I will correct it" opens the weight for editing.
 * Purity cell: karat / fineness / percent. Two mobiles: the chosen number.
 */
export function rowQuestionAction(rowRef: string, issue: ImportIssue, option: string): RowQuestionAction {
  if (issue.kind !== "question" || !issue.options?.includes(option)) return null;
  if (issue.field === "grossWeight" && rowRef.startsWith("item:")) {
    const i = at(HEAVY_GOLD_OPTIONS, option);
    if (i === 0) return { send: { rowRef, field: "item.grossWeight", choice: "GRAMS" } };
    if (i === 1) return { editField: "item.grossWeight" };
    return null;
  }
  if (issue.field === "purity" && rowRef.startsWith("item:")) {
    const choice = (["karat", "fineness", "percent"] as const)[at(PURITY_QUESTION_OPTIONS, option)];
    return choice ? { send: { rowRef, field: "item.purity", choice } } : null;
  }
  if (issue.field === "mobile" && rowRef.startsWith("customer:") && /^[6-9]\d{9}$/.test(option)) {
    return { send: { rowRef, field: "customer.mobile", choice: option } };
  }
  return null;
}
