// lib/import/stage/items.ts
//
// One pledge item from one row: item type and name, metal, weights, purity
// and quantity (docs/import-feature.md §3). Anything the file does not say is
// asked once per file, column or item type, never once per row.

import { formatDecimal, multiply, parseDecimal, roundDecimal, trimDecimal } from "../normalize/decimal";
import { normalizeNumber } from "../normalize/numbers";
import { normalizePurity } from "../normalize/purity";
import { cleanText, isEmptyCell, isIssue, questionIssue, toAsciiDigits } from "../normalize/result";
import { normalizeText } from "../normalize/text";
import { type WeightUnit, detectWeightUnitFromHeader, normalizeWeight } from "../normalize/weight";
import type { FieldKey } from "../ai/fields";
import type { CellValue, TableRow } from "../parse";
import { PLAUSIBLE_GOLD_ITEM_MAX_GRAMS } from "../targetSchema";
import type { ImportIssue } from "../types";
import { looksLikeSeveralItems, typeKey, typeName } from "./itemType";
import { detectMetal } from "./metal";
import { type Draft, type Run, type TypeRequest, ask, cell, edited, fileCell, has, hasFor, header, newDraft, note, rowAnswer, take } from "./run";
import { MAX_ANSWER_KEY, type Metal, PURITY_ANSWERS, ROW_ANSWER_GRAMS } from "./types";

export type ItemDraft = Draft & {
  rowRef: string;
  rowNumber: number;
  /** The owner chose this item's type on the row itself (set when the types are settled). */
  ownType?: true;
};

import { HEAVY_GOLD_OPTIONS, PURITY_OPTIONS, SINGLE_WEIGHT_OPTIONS, TOLA_OPTIONS, WEIGHT_UNIT_OPTIONS } from "./options";
import { ownValue } from "../ownKey";

export { PURITY_OPTIONS, SINGLE_WEIGHT_OPTIONS, TOLA_OPTIONS, WEIGHT_UNIT_OPTIONS };

const UNKNOWN_UNIT = /^Unknown weight unit "(.*)"/;
const TOLA = /^This weight is in tola/;

const NUMBER_TOKEN = /\d[\d,]*(?:\.\d+)?|\.\d+/;

/** Metal from the metal column or, failing that, from the words of the item text. */
function detectedMetal(run: Run, item: ItemDraft, row: TableRow, text: string): { metal: Metal | null; failed: boolean } {
  const raw = cell(run, row, "item.metalType");
  if (isEmptyCell(raw)) return { metal: detectMetal(text), failed: false };
  const metal = detectMetal(String(raw));
  if (metal === null) {
    item.issues.push({ rowRef: item.rowRef, field: "metalType", kind: "error", message: "Unknown metal. Use Gold or Silver" });
  }
  return { metal, failed: metal === null };
}

/**
 * The item's description: its text, name and metal, and what it needs from the
 * Item types step. The text comes from the file (the type column, else the
 * name column: one column feeds both), so a row always belongs to the line of
 * its file text. The owner's row changes are separate: an edit of
 * item.itemType is the row's own type (chosen from the shared list), an edit
 * of item.itemName is the item's name. The type itself is settled once every
 * item is built (itemTypes.ts); the item name is never changed by it (owner
 * decision A10).
 */
function readDescription(run: Run, item: ItemDraft, row: TableRow): TypeRequest {
  const typeCol: FieldKey | null = has(run, "item.itemType") ? "item.itemType" : has(run, "item.itemName") ? "item.itemName" : null;
  const nameCol: FieldKey | null = has(run, "item.itemName") ? "item.itemName" : typeCol;
  item.raw.itemType = typeCol === null ? null : fileCell(run, row, typeCol);
  if (nameCol !== null && nameCol !== typeCol) item.raw.itemName = fileCell(run, row, nameCol);

  const typeText = normalizeText(typeCol === null ? null : fileCell(run, row, typeCol), { rowRef: item.rowRef, field: "itemType" });
  const textIssue = isIssue(typeText) ? typeText : null;
  const text = isIssue(typeText) || typeText.value === null ? "" : typeText.value;

  const nameCtx = { rowRef: item.rowRef, field: "itemName" };
  let fullText = text;
  let nameFromText = false;
  if (edited(run, row, "item.itemName")) {
    const name = take(item, "itemName", normalizeText(cell(run, row, "item.itemName"), nameCtx));
    if (name !== null) fullText = `${text} ${name}`.trim();
  } else if (nameCol !== null && nameCol !== typeCol) {
    const name = take(item, "itemName", normalizeText(fileCell(run, row, nameCol), nameCtx));
    if (name !== null) fullText = `${text} ${name}`.trim();
  } else if (nameCol !== null) {
    nameFromText = true;
    if (text !== "") item.data.itemName = text;
  }

  const own = edited(run, row, "item.itemType") ? cell(run, row, "item.itemType") : null;
  const ownChoice = typeof own === "string" && typeName(own) !== "" ? typeName(own) : null;

  const key = text === "" ? "" : typeKey(text);
  const several = text !== "" && looksLikeSeveralItems(text);
  if (several) note(run, "SEVERAL_ITEMS", item.rowNumber);
  // A text that is several items, has no type words, or whose key is too long to be an answer key, is fixed
  // on its row, not on the step.
  const inLine = key !== "" && !several && key.length <= MAX_ANSWER_KEY;

  const found = detectedMetal(run, item, row, fullText);
  let metal = found.metal;
  if (metal === null && !found.failed && inLine) metal = ownValue(run.answers.metalByType, key) ?? null;
  if (metal === null && !found.failed && inLine) item.pending.add("metalType");
  if (metal !== null) item.data.metalType = metal;

  const request: TypeRequest = {
    item,
    key,
    inLine,
    text,
    ownChoice,
    textIssue,
    nameFromText: nameFromText && !edited(run, row, "item.itemName"),
    metal,
    metalFailed: found.failed,
    purityTable: false,
    // A type problem goes after the metal problem and before the weight problems, as it always has.
    issueAt: item.issues.length,
  };
  run.typeRequests.push(request);
  return request;
}

/** number of tola x grams per tola, rounded to 3 decimals. */
function tolaToGrams(amount: string, gramsPerTola: string): string | null {
  const a = parseDecimal(amount);
  const b = parseDecimal(gramsPerTola);
  if (!a || !b) return null;
  return trimDecimal(formatDecimal(roundDecimal(multiply(a, b), 3)));
}

/**
 * One weight cell in grams. An unknown unit word is asked once per word, and
 * tola once per file: never once per row.
 */
function readWeight(run: Run, item: ItemDraft, field: "grossWeight" | "netWeight", raw: CellValue, unit: WeightUnit): void {
  const ctx = { rowRef: item.rowRef, field };
  let result = normalizeWeight(raw, ctx, unit);
  if (isIssue(result) && result.kind === "question") {
    const numeric = normalizeNumber(
      typeof raw === "string" ? (NUMBER_TOKEN.exec(toAsciiDigits(cleanText(raw)))?.[0] ?? "") : raw,
      ctx,
    );
    const amount = isIssue(numeric) ? null : numeric.value;
    const word = UNKNOWN_UNIT.exec(result.message)?.[1]?.toLowerCase();

    if (amount !== null && TOLA.test(result.message)) {
      const answer = run.answers.tola;
      if (answer === undefined) {
        item.pending.add(field);
        ask(run, {
          id: "TOLA",
          kind: "TOLA",
          field: `item.${field}`,
          message: "Some weights are written in tola. How many grams is one tola in this file?",
          options: TOLA_OPTIONS,
        });
        return;
      }
      if (answer.mode === "MANUAL") {
        item.issues.push({ ...ctx, kind: "error", message: "This weight is in tola. Enter the weight in grams" });
        return;
      }
      const grams = tolaToGrams(amount, answer.gramsPerTola);
      if (grams === null) item.issues.push({ ...ctx, kind: "error", message: "Not a valid weight" });
      else item.data[field] = grams;
      return;
    }

    if (amount !== null && word !== undefined) {
      const answer = ownValue(run.answers.weightUnits, word);
      if (answer === undefined) {
        item.pending.add(field);
        ask(run, {
          id: `WEIGHT_UNIT:${word}`,
          kind: "WEIGHT_UNIT",
          field: `item.${field}`,
          message: `Which unit is "${word}"?`,
          options: WEIGHT_UNIT_OPTIONS,
          subject: word,
        });
        return;
      }
      result = normalizeWeight(amount, ctx, answer);
    }
  }
  take(item, field, result);
}

function readWeights(run: Run, item: ItemDraft, row: TableRow): void {
  const fields = ["grossWeight", "netWeight"] as const;
  const mapped = fields.filter((field) => hasFor(run, row, `item.${field}`));
  for (const field of mapped) {
    const key = `item.${field}` as const;
    if (has(run, key)) item.raw[field] = fileCell(run, row, key);
    // An edited weight is in grams, whatever unit the column's header names.
    const unit = edited(run, row, key) ? "g" : (detectWeightUnitFromHeader(header(run, key)) ?? "g");
    readWeight(run, item, field, cell(run, row, key), unit);
  }
  const [only] = mapped;
  if (mapped.length !== 1 || !only) return;

  // One weight column: copied to the other field only when the owner said yes.
  const other = only === "grossWeight" ? "netWeight" : "grossWeight";
  const answer = run.answers.singleWeight;
  if (answer === undefined) {
    item.pending.add(other);
    ask(run, {
      id: "SINGLE_WEIGHT",
      kind: "SINGLE_WEIGHT",
      field: `item.${other}`,
      message: "The file has one weight column. Use it as both gross and net weight?",
      options: SINGLE_WEIGHT_OPTIONS,
    });
  } else if (answer) {
    item.mirrors[other] = only;
    if (item.data[only] !== undefined) item.data[other] = item.data[only];
    else item.pending.add(other);
  }
}

function readPurity(run: Run, item: ItemDraft, row: TableRow, request: TypeRequest): void {
  const { metal } = request;
  if (hasFor(run, row, "item.purity")) {
    if (has(run, "item.purity")) item.raw.purity = fileCell(run, row, "item.purity");
    // The owner's answer to "karat, fineness or percent?" on this row.
    const said = rowAnswer(run, row, "item.purity");
    const mode = PURITY_ANSWERS.find((answer) => answer === said);
    take(item, "purity", normalizePurity(cell(run, row, "item.purity"), { rowRef: item.rowRef, field: "purity" }, mode));
    return;
  }
  const answer = run.answers.purity;
  if (answer === undefined) {
    item.pending.add("purity");
    ask(run, {
      id: "PURITY",
      kind: "PURITY",
      field: "item.purity",
      message: "The file has no purity column. How should purity be set?",
      options: PURITY_OPTIONS,
    });
    return;
  }
  // Without a metal there is nothing to look up yet: the metal problem is the one reported.
  if (metal === null) {
    item.pending.add("purity");
    return;
  }
  if (answer.mode === "DEFAULT") {
    item.data.purity = metal === "GOLD" ? answer.gold : answer.silver;
    return;
  }
  // Per type and metal: looked up once the type is settled (itemTypes.ts).
  item.pending.add("purity");
  request.purityTable = true;
}

/** Builds the item written on one row. */
export function buildItem(run: Run, row: TableRow): ItemDraft {
  const item: ItemDraft = { ...newDraft(), rowRef: `item:${row.rowNumber}`, rowNumber: row.rowNumber };

  const request = readDescription(run, item, row);
  const { metal } = request;
  readWeights(run, item, row);
  readPurity(run, item, row, request);

  const quantity = cell(run, row, "item.quantity");
  if (!isEmptyCell(quantity)) {
    item.data.quantity = typeof quantity === "number" ? quantity : toAsciiDigits(cleanText(String(quantity)));
  }

  const confirmedGrams = rowAnswer(run, row, "item.grossWeight") === ROW_ANSWER_GRAMS;
  if (metal === "GOLD" && !confirmedGrams && Number(item.data.grossWeight) > PLAUSIBLE_GOLD_ITEM_MAX_GRAMS) {
    const heavy: ImportIssue = questionIssue(
      { rowRef: item.rowRef, field: "grossWeight" },
      `This gold item weighs more than ${PLAUSIBLE_GOLD_ITEM_MAX_GRAMS} g. Is the weight in grams?`,
      HEAVY_GOLD_OPTIONS,
    );
    item.issues.push(heavy);
  }
  return item;
}
