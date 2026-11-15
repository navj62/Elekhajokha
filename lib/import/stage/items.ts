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
import type { CellValue, TableRow } from "../parse";
import { PLAUSIBLE_GOLD_ITEM_MAX_GRAMS } from "../targetSchema";
import type { ImportIssue } from "../types";
import { cleanItemText, findLabel, looksLikeSeveralItems, matchCatalogue, suggestType, typeKey } from "./itemType";
import { detectMetal } from "./metal";
import { type Draft, type Run, ask, cell, edited, fileCell, has, hasFor, header, newDraft, note, rowAnswer, take } from "./run";
import { type ItemSetupRow, type Metal, PURITY_ANSWERS, ROW_ANSWER_GRAMS } from "./types";

export type ItemDraft = Draft & { rowRef: string; rowNumber: number };

export const TOLA_OPTIONS = ["11.664 g (standard tola)", "10 g", "I will enter these weights in grams"];
export const SINGLE_WEIGHT_OPTIONS = ["Yes, use it as both", "No, I will enter the net weight"];
export const PURITY_OPTIONS = ["One purity for gold and one for silver", "Purity for each item type and metal"];
export const WEIGHT_UNIT_OPTIONS = ["Grams", "Kilograms", "Milligrams"];

const UNKNOWN_UNIT = /^Unknown weight unit "(.*)"/;
const TOLA = /^This weight is in tola/;

/** Compares item type labels: case and spacing do not matter. */
function labelKey(label: string): string {
  return label.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}
const NUMBER_TOKEN = /\d[\d,]*(?:\.\d+)?|\.\d+/;

/** The line of the "Item setup" table for an item text; created on first use. */
function setupRow(run: Run, key: string, text: string): ItemSetupRow {
  let row = run.itemSetup.get(key);
  if (!row) {
    row = { key, text: cleanItemText(text), rowCount: 0, needsType: false, needsMetal: false };
    run.itemSetup.set(key, row);
  }
  return row;
}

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
 * Item type and metal for one item. What the file does not settle goes into
 * the Item setup table: one line per distinct item text, however many rows.
 */
function readTypeAndMetal(
  run: Run,
  item: ItemDraft,
  row: TableRow,
  typeText: string,
  fullText: string,
): { label: string | null; metal: Metal | null } {
  const key = typeKey(typeText);
  const several = typeText !== "" && looksLikeSeveralItems(typeText);
  if (several) note(run, "SEVERAL_ITEMS", item.rowNumber);
  // A text that is several items, or has no type words, is fixed on its row, not in the table.
  const inTable = key !== "" && !several;

  const found = detectedMetal(run, item, row, fullText);
  let metal = found.metal;
  if (metal === null && !found.failed && inTable) metal = run.answers.metalByType?.[key] ?? null;

  let label = typeText === "" ? null : matchCatalogue(typeText, run.context.itemTypes, metal);
  if (label === null && inTable) {
    const answer = run.answers.itemTypes?.[key];
    if (answer?.action === "MAP") label = findLabel(answer.label, run.context.itemTypes);
    else if (answer?.action === "CREATE" && cleanText(answer.label) !== "") {
      const created = cleanText(answer.label).normalize("NFC").replace(/\s+/g, " ");
      label = findLabel(created, run.context.itemTypes);
      if (label === null) {
        // One new type per name, whatever its case, spacing or Unicode form: labelled as first written.
        const key = labelKey(created);
        label = run.newItemTypes.get(key) ?? created;
        run.newItemTypes.set(key, label);
      }
    }
  }

  const needsType = label === null && typeText !== "";
  const needsMetal = metal === null && !found.failed;
  if (inTable && (needsType || needsMetal)) {
    const line = setupRow(run, key, typeText);
    line.rowCount += 1;
    if (needsType) {
      line.needsType = true;
      const suggestion = suggestType(typeText, run.context.itemTypes, metal);
      if (suggestion !== null && line.suggestedType === undefined) line.suggestedType = suggestion;
      item.pending.add("itemType");
    }
    if (needsMetal) {
      line.needsMetal = true;
      item.pending.add("metalType");
    }
  } else if (needsType) {
    item.issues.push({ rowRef: item.rowRef, field: "itemType", kind: "error", message: "Choose the item type" });
  }

  if (label !== null) item.data.itemType = label;
  if (metal !== null) item.data.metalType = metal;
  return { label, metal };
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
      const answer = run.answers.weightUnits?.[word];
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

function readPurity(run: Run, item: ItemDraft, row: TableRow, type: { label: string | null }, metal: Metal | null): void {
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
  // Without a metal (or, for the table, a type) there is nothing to look up yet:
  // the metal or type problem is the one reported.
  if (metal === null || (answer.mode === "TABLE" && type.label === null)) {
    item.pending.add("purity");
    return;
  }
  if (answer.mode === "DEFAULT") {
    item.data.purity = metal === "GOLD" ? answer.gold : answer.silver;
    return;
  }
  const wanted = labelKey(type.label ?? "");
  const found = answer.rows.find((entry) => labelKey(entry.itemType) === wanted && entry.metal === metal);
  if (found) {
    item.data.purity = found.purity;
    return;
  }
  // No purity for this type and metal yet: one more line in the Item setup table.
  item.pending.add("purity");
  run.purityNeeded.set(`${wanted}|${metal}`, { itemType: type.label ?? "", metal });
}

/** Builds the item written on one row. */
export function buildItem(run: Run, row: TableRow): ItemDraft {
  const item: ItemDraft = { ...newDraft(), rowRef: `item:${row.rowNumber}`, rowNumber: row.rowNumber };

  // If only one of itemType / itemName is mapped, that column feeds both.
  const typeSource = hasFor(run, row, "item.itemType") ? "item.itemType" : "item.itemName";
  const nameSource = hasFor(run, row, "item.itemName") ? "item.itemName" : "item.itemType";
  item.raw.itemType = fileCell(run, row, typeSource);
  if (nameSource !== typeSource) item.raw.itemName = fileCell(run, row, nameSource);

  const typeText = normalizeText(cell(run, row, typeSource), { rowRef: item.rowRef, field: "itemType" });
  let text = "";
  if (isIssue(typeText)) item.issues.push(typeText);
  else if (typeText.value !== null) text = typeText.value;

  let fullText = text;
  if (nameSource === typeSource) {
    if (text !== "") item.data.itemName = text;
  } else {
    const name = take(item, "itemName", normalizeText(cell(run, row, nameSource), { rowRef: item.rowRef, field: "itemName" }));
    if (name !== null) fullText = `${text} ${name}`.trim();
  }

  const type = isIssue(typeText)
    ? { label: null, metal: detectedMetal(run, item, row, fullText).metal }
    : readTypeAndMetal(run, item, row, text, fullText);
  const metal = type.metal;
  if (metal !== null) item.data.metalType = metal;
  if (type.label !== null && metal !== null) {
    run.combos.set(`${labelKey(type.label)}|${metal}`, { itemType: type.label, metal });
  }
  readWeights(run, item, row);
  readPurity(run, item, row, type, metal);

  const quantity = cell(run, row, "item.quantity");
  if (!isEmptyCell(quantity)) {
    item.data.quantity = typeof quantity === "number" ? quantity : toAsciiDigits(cleanText(String(quantity)));
  }

  const confirmedGrams = rowAnswer(run, row, "item.grossWeight") === ROW_ANSWER_GRAMS;
  if (metal === "GOLD" && !confirmedGrams && Number(item.data.grossWeight) > PLAUSIBLE_GOLD_ITEM_MAX_GRAMS) {
    const heavy: ImportIssue = questionIssue(
      { rowRef: item.rowRef, field: "grossWeight" },
      `This gold item weighs more than ${PLAUSIBLE_GOLD_ITEM_MAX_GRAMS} g. Is the weight in grams?`,
      ["Yes, it is in grams", "No, I will correct it"],
    );
    item.issues.push(heavy);
  }
  return item;
}
