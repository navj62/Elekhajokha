// lib/import/stage/itemTypes.ts
//
// The Item types step (owner decisions D1-D6, A1-A12, 2026-12-02): every
// distinct item text of the file is one line, settled once for all its rows,
// before any row is fixed. Runs once every item is built, because a line's
// type can be a new type another line names.
//
// - Lines are keyed by typeKey of the file text (A4). Every text has a line,
//   also one the catalogue matched automatically (A3).
// - A line's answer comes first: an existing type (MAP) or a new type
//   (CREATE) under the name the owner gave. A name that is already a type of
//   the shop, or that another line gives, joins that type (D2, compared with
//   labelKey only). Without an answer the catalogue match is used; a tie is
//   never guessed (A7).
// - One shared list feeds every dropdown (D3): the shop's types once each,
//   then this import's new ones.
// - A type chosen on the row itself wins over its line (A1). One that is no
//   longer in the shared list is an error on the row.
// - Purity per type and metal (D4) is looked up once the type is known.
// - When only the gold and the silver type of one name fit and the metal is
//   unknown, only the metal is asked; the type follows it (owner decision O3).
//
// Pure and client-safe: no server imports.

import { cleanItemText, catalogueMatcher, labelKey, typeName } from "./itemType";
import type { Run, TypeRequest } from "./run";
import type { ItemTypeEntry, ItemTypeLine } from "./types";
import { ownValue } from "../ownKey";

/** Error on a row whose own type is no longer in the shared list (deleted, or its line left the import). */
export const OWN_TYPE_GONE = "This item type is not in the list any more. Choose another.";
const CHOOSE_TYPE = "Choose the item type";
const EXAMPLE_ROWS = 3;

export type SettledItemTypes = {
  lines: ItemTypeLine[];
  list: ItemTypeEntry[];
  /** New types that at least one item uses, in the order items were built. */
  newItemTypes: string[];
  /** Rows still waiting for a type, a metal or a purity: what the Item types step's answers affect. */
  openRows: number;
};

type LineState = {
  key: string;
  requests: TypeRequest[];
  /** The type every row of the line gets from the owner's answer, or null. */
  answered: { decided: "MAP" | "CREATE"; label: string; name?: string; joins?: ItemTypeLine["joins"]; newKey?: string } | null;
  /** The line has an answer that no longer resolves (an existing type that was deleted). */
  answerGone: boolean;
  autoLabels: string[];
  tie: Set<string>;
  suggestedType?: string;
  /** O3: the line's rows wait only for their metal, which picks one of these two types. */
  metalVariants?: { GOLD: string; SILVER: string };
  /** Known metals of the line's rows that follow the line (not their own type). */
  metals: Set<"GOLD" | "SILVER">;
  needsType: boolean;
  needsMetal: boolean;
};

export function settleItemTypes(run: Run): SettledItemTypes {
  const matcher = catalogueMatcher(run.context.itemTypes);
  const { index } = matcher;
  const answers = run.answers.itemTypes ?? {};

  // Lines, by typeKey, holding their items in the order they were built.
  const states = new Map<string, LineState>();
  for (const request of run.typeRequests) {
    if (!request.inLine) continue;
    let state = states.get(request.key);
    if (!state) {
      state = {
        key: request.key,
        requests: [],
        answered: null,
        answerGone: false,
        autoLabels: [],
        tie: new Set(),
        metals: new Set(),
        needsType: false,
        needsMetal: false,
      };
      states.set(request.key, state);
    }
    state.requests.push(request);
  }

  // This import's new types: the names of CREATE answers that are not types of the shop yet. One type per
  // name, whatever its case, spacing or Unicode form, spelled as the first item to use it writes it.
  const newTypes = new Map<string, string>();
  for (const request of run.typeRequests) {
    const answer = request.inLine ? ownValue(answers, request.key) : undefined;
    if (answer?.action !== "CREATE") continue;
    const name = typeName(answer.label);
    const key = labelKey(name);
    if (key === "" || index.byKey.has(key) || newTypes.has(key)) continue;
    newTypes.set(key, name);
  }
  const list: ItemTypeEntry[] = [
    ...index.types.map((type): ItemTypeEntry => ({ label: type.label, source: type.isDefault ? "STANDARD" : "YOURS" })),
    ...[...newTypes.values()].map((label): ItemTypeEntry => ({ label, source: "NEW" })),
  ];
  /** A type of the shared list, by any spelling of its name. */
  const resolve = (name: string): string | null => {
    const key = labelKey(name);
    return index.byKey.get(key)?.label ?? newTypes.get(key) ?? null;
  };

  for (const state of states.values()) {
    const answer = ownValue(answers, state.key);
    if (answer?.action === "MAP") {
      const label = resolve(answer.label);
      if (label === null) state.answerGone = true;
      else state.answered = { decided: "MAP", label };
    } else if (answer?.action === "CREATE" && typeName(answer.label) !== "") {
      const name = typeName(answer.label);
      const existing = index.byKey.get(labelKey(name));
      state.answered = existing
        ? { decided: "CREATE", label: existing.label, name, joins: { label: existing.label, source: existing.isDefault ? "STANDARD" : "YOURS" } }
        : { decided: "CREATE", label: newTypes.get(labelKey(name)) ?? name, name, newKey: labelKey(name) };
    }
  }

  const used = new Map<string, string>();
  let openRows = 0;
  const put = (request: TypeRequest, message: string, field = "itemType") => {
    request.item.issues.splice(request.issueAt, 0, { rowRef: request.item.rowRef, field, kind: "error", message });
  };

  for (const request of run.typeRequests) {
    const { item, metal } = request;
    const state = request.inLine ? states.get(request.key) : undefined;
    let label: string | null = null;
    let waiting = false;

    if (request.ownChoice !== null) {
      // The row's own type wins over its line (A1).
      item.ownType = true;
      label = resolve(request.ownChoice);
      if (label === null) put(request, OWN_TYPE_GONE);
      // The file's text could not be read: with the type chosen, only the item name is still missing.
      if (request.textIssue && request.nameFromText) item.issues.unshift({ ...request.textIssue, field: "itemName" });
    } else if (request.textIssue) {
      item.issues.unshift(request.textIssue);
    } else if (state === undefined) {
      // No line (several items in one cell, or no type words): fixed on the row.
      if (request.text !== "") {
        const match = matcher.match(request.text, metal);
        if (match !== null && "label" in match) label = match.label;
        else put(request, CHOOSE_TYPE);
      }
    } else if (state.answered) {
      label = state.answered.label;
    } else {
      const match = state.answerGone ? null : matcher.match(request.text, metal);
      if (match !== null && "label" in match) {
        label = match.label;
        if (!state.autoLabels.includes(label)) state.autoLabels.push(label);
      } else {
        // O3: only the gold and the silver type of one name fit and the metal is still to be asked: the
        // metal answer picks the type, so the row waits for its metal only (not counted as a type decision).
        const variants = metal === null && !request.metalFailed && !state.answerGone ? matcher.metalVariants(request.text) : null;
        if (variants !== null) {
          state.metalVariants = variants;
          item.pending.add("itemType");
        } else {
          if (match !== null) for (const tied of match.tie) state.tie.add(tied);
          if (state.suggestedType === undefined) {
            const suggestion = matcher.suggest(request.text, metal);
            if (suggestion !== null) state.suggestedType = suggestion;
          }
          waiting = true;
        }
      }
    }

    if (label !== null) {
      item.data.itemType = label;
      const key = labelKey(label);
      if (!index.byKey.has(key) && !used.has(key)) used.set(key, label);
    }
    if (waiting) {
      item.pending.add("itemType");
      if (state) state.needsType = true;
    }
    if (state && request.ownChoice === null && metal !== null) state.metals.add(metal);
    const needsMetal = state !== undefined && metal === null && !request.metalFailed;
    if (state && needsMetal) state.needsMetal = true;

    // A row the step's answers still affect: waiting for a type, a metal, or only a purity (once per row,
    // also a row with no line whose own type and metal have no purity yet).
    let open = state !== undefined && (waiting || needsMetal);
    if (label !== null && metal !== null) {
      run.combos.set(`${labelKey(label)}|${metal}`, { itemType: label, metal });
      if (request.purityTable && readPurityTable(run, request, label, metal)) open = true;
    }
    if (open) openRows += 1;
  }

  // Lines, in sheet order.
  const sharing = new Map<string, number>();
  for (const state of states.values()) {
    const newKey = state.answered?.newKey;
    if (newKey !== undefined) sharing.set(newKey, (sharing.get(newKey) ?? 0) + 1);
  }
  const lines = [...states.values()]
    .map((state) => toLine(state, sharing, index.duplicates))
    .sort((a, b) => (a.exampleRows[0] ?? 0) - (b.exampleRows[0] ?? 0));

  return { lines, list, newItemTypes: [...used.values()], openRows };
}

/**
 * Purity per type and metal (D4), once the type is known; a pair with no purity yet is one more line to
 * answer. Returns whether this row still waits for that purity.
 */
function readPurityTable(run: Run, request: TypeRequest, label: string, metal: "GOLD" | "SILVER"): boolean {
  const answer = run.answers.purity;
  if (answer?.mode !== "TABLE") return false;
  const wanted = labelKey(label);
  const found = answer.rows.find((entry) => labelKey(entry.itemType) === wanted && entry.metal === metal);
  if (found) {
    request.item.data.purity = found.purity;
    request.item.pending.delete("purity");
    return false;
  }
  run.purityNeeded.set(`${wanted}|${metal}`, { itemType: label, metal });
  return true;
}

function toLine(state: LineState, sharing: ReadonlyMap<string, number>, duplicates: ReadonlySet<string>): ItemTypeLine {
  const byRow = [...state.requests].sort((a, b) => a.item.rowNumber - b.item.rowNumber);
  const first = byRow[0];
  const text = first?.text ?? "";
  const spellings = new Set(byRow.map((request) => request.text));
  const ownChoices = byRow.filter((request) => request.ownChoice !== null).length;
  const others = byRow.length - ownChoices;

  let decided: ItemTypeLine["decided"] = null;
  let labels: string[] = [];
  if (state.answered) {
    decided = state.answered.decided;
    labels = [state.answered.label];
  } else if (!state.answerGone && others > 0 && !state.needsType && state.autoLabels.length > 0) {
    decided = "AUTO";
    labels = state.autoLabels;
  }

  const line: ItemTypeLine = {
    key: state.key,
    text,
    cleaned: cleanItemText(text),
    otherSpellings: spellings.size - 1,
    rowCount: byRow.length,
    exampleRows: byRow.slice(0, EXAMPLE_ROWS).map((request) => request.item.rowNumber),
    decided,
    labels,
    needsType: state.needsType,
    needsMetal: state.needsMetal,
    ownChoices,
  };
  if (state.answered?.name !== undefined) line.name = state.answered.name;
  if (state.answered?.joins) line.joins = state.answered.joins;
  const newKey = state.answered?.newKey;
  if (newKey !== undefined) line.sharedWith = (sharing.get(newKey) ?? 1) - 1;
  if (labels.some((label) => duplicates.has(labelKey(label)))) line.duplicateInCatalogue = true;
  if (state.needsType && state.suggestedType !== undefined) line.suggestedType = state.suggestedType;
  if (state.needsType && state.tie.size > 0) line.tie = [...state.tie];
  if (state.needsMetal && state.metalVariants !== undefined) line.metalVariants = state.metalVariants;
  if (state.metals.size === 2) line.bothMetals = true;
  return line;
}
