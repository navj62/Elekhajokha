// lib/import/ui/itemTypeDrafts.ts
//
// The Item types step's choices before they are saved (owner decisions D1-D6,
// A1-A12, 2026-12-02): what each line shows, the notes under it, the filters
// and search, and the one answers patch a Save sends. Pure and client-safe.
//
// Names are compared with labelKey only, the one comparison of type names
// (lib/import/stage/itemType.ts); the server checks everything again.

import { ownValue } from "../ownKey";
import { labelKey, typeName } from "../stage/itemType";
import type { ItemTypeEntry, ItemTypeLine, Metal, PurityAnswer } from "../stage/types";
import { isDecimalText, purityKey } from "./answerOptions";
import type { AnswersPatchBody } from "./bodies";
import type { FileAnswers } from "./types";

/** The app's item type rule (app/api/item-types/route.ts): at most 50 characters. */
export const MAX_TYPE_NAME = 50;
/** Lines per page on the step. */
export const LINES_PER_PAGE = 50;

/** A line's choice: one of the shop's types or this import's (by name), or a new type under a name. */
export type LineChoice = { mode: "EXISTING"; label: string | null } | { mode: "NEW"; name: string };

/** The owner's unsaved choices, kept across pages until Save. */
export type Drafts = {
  /** Per line key: only lines the owner touched. */
  types: Readonly<Record<string, LineChoice>>;
  metals: Readonly<Record<string, Metal>>;
  /** purityKey(type, metal) → the purity as typed. */
  purity: Readonly<Record<string, string>>;
};

export const EMPTY_DRAFTS: Drafts = { types: {}, metals: {}, purity: {} };

export const ITEM_TYPE_TEXTS = {
  nameEmpty: "Type a name for the new type.",
  nameTooLong: `Item type names can be at most ${MAX_TYPE_NAME} characters.`,
  purity: "Type each purity as a number, for example 91.6.",
  fixLines: "Fix the lines marked below before saving.",
  /** Chip and note of a line whose choice is not finished: it is not saved (and not counted as unsaved). */
  unfinishedChip: "Not finished",
  unfinished: "Choose a type to finish this line. Until then it is not saved.",
  /** Owner decision O2: one type chosen for a line with gold and silver rows. */
  bothMetals: "This name has gold and silver rows. Your choice applies to both. You can change single rows in the preview.",
  /** Owner decision O3: the metal answer picks the type. */
  metalDecides: (variants: { GOLD: string; SILVER: string }) => `The type follows the metal: ${variants.GOLD} for gold, ${variants.SILVER} for silver.`,
} as const;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** The line as saved on the server, as a choice. Null while it has none. */
export function savedChoice(line: ItemTypeLine): LineChoice | null {
  if (line.decided === "CREATE") return { mode: "NEW", name: line.name ?? line.labels[0] ?? "" };
  if (line.decided === "MAP") return { mode: "EXISTING", label: line.labels[0] ?? null };
  // Matched automatically: one type, or one per metal (then no single type is shown).
  if (line.decided === "AUTO") return { mode: "EXISTING", label: line.labels.length === 1 ? (line.labels[0] ?? null) : null };
  return null;
}

/**
 * What a line shows: the owner's draft, else the saved state, else its
 * suggestion (marked Suggested; never stored unless the line was seen, A12).
 */
export function shownChoice(line: ItemTypeLine, drafts: Drafts): { choice: LineChoice | null; suggested: boolean } {
  const own = ownValue(drafts.types, line.key);
  if (own) return { choice: own, suggested: false };
  const saved = savedChoice(line);
  if (saved) return { choice: saved, suggested: false };
  if (line.needsType && line.suggestedType !== undefined) return { choice: { mode: "EXISTING", label: line.suggestedType }, suggested: true };
  return { choice: null, suggested: false };
}

function sameChoice(a: LineChoice | null, b: LineChoice | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.mode === "EXISTING" && b.mode === "EXISTING") return (a.label === null ? "" : labelKey(a.label)) === (b.label === null ? "" : labelKey(b.label));
  if (a.mode === "NEW" && b.mode === "NEW") return typeName(a.name) === typeName(b.name);
  return false;
}

/** A line's draft differs from what is saved. */
export const isChanged = (line: ItemTypeLine, drafts: Drafts): boolean => {
  const own = ownValue(drafts.types, line.key);
  return own !== undefined && !sameChoice(own, savedChoice(line));
};

/** A choice not finished yet: "Existing type" with no type picked, or "New type" with a blank name. */
export function isUnfinished(choice: LineChoice): boolean {
  return choice.mode === "EXISTING" ? choice.label === null || typeName(choice.label) === "" : typeName(choice.name) === "";
}

/** The problem with a choice, or null. Only a new type's name can have one. */
export function choiceProblem(choice: LineChoice | null): string | null {
  if (choice === null || choice.mode !== "NEW") return null;
  const name = typeName(choice.name);
  if (name === "") return ITEM_TYPE_TEXTS.nameEmpty;
  if (name.length > MAX_TYPE_NAME) return ITEM_TYPE_TEXTS.nameTooLong;
  return null;
}

/** The shop's types (standard, then its own), by labelKey. */
function shopTypes(list: readonly ItemTypeEntry[]): Map<string, ItemTypeEntry> {
  return new Map(list.filter((entry) => entry.source !== "NEW").map((entry) => [labelKey(entry.label), entry]));
}

/** The new type a line makes, by labelKey, or null (an existing type, or nothing yet). Spelled as written. */
function newTypeOf(choice: LineChoice | null, shop: ReadonlyMap<string, ItemTypeEntry>, newNames: ReadonlyMap<string, string>): { key: string; name: string } | null {
  if (choice === null) return null;
  const name = choice.mode === "NEW" ? typeName(choice.name) : (choice.label ?? "");
  const key = labelKey(name);
  if (key === "" || shop.has(key)) return null;
  if (choice.mode === "EXISTING" && !newNames.has(key)) return null;
  return { key, name };
}

/** This import's new types, saved and unsaved, by labelKey → the first spelling (saved list first, then lines in order). */
export function newTypeNames(lines: readonly ItemTypeLine[], drafts: Drafts, list: readonly ItemTypeEntry[]): Map<string, string> {
  const shop = shopTypes(list);
  const names = new Map<string, string>();
  for (const entry of list) if (entry.source === "NEW" && !names.has(labelKey(entry.label))) names.set(labelKey(entry.label), entry.label);
  for (const line of lines) {
    const { choice } = shownChoice(line, drafts);
    if (choice?.mode !== "NEW") continue;
    const name = typeName(choice.name);
    const key = labelKey(name);
    if (key !== "" && !shop.has(key) && !names.has(key) && name.length <= MAX_TYPE_NAME) names.set(key, name);
  }
  return names;
}

export type PickerOption = { value: string; label: string; group: string };

/** The one shared list (D3) as picker options: standard types, the shop's types, then new types of this import. */
export function typeOptions(list: readonly ItemTypeEntry[], newNames: ReadonlyMap<string, string>): PickerOption[] {
  const group = { STANDARD: "Standard types", YOURS: "Your types", NEW: "New in this import" } as const;
  const options: PickerOption[] = list.filter((entry) => entry.source !== "NEW").map((entry) => ({ value: entry.label, label: entry.label, group: group[entry.source] }));
  for (const name of newNames.values()) options.push({ value: name, label: name, group: group.NEW });
  return options;
}

/** The notes under a line, worked out live from the drafts. */
export function lineNotes(line: ItemTypeLine, lines: readonly ItemTypeLine[], drafts: Drafts, list: readonly ItemTypeEntry[]): string[] {
  const notes: string[] = [];
  const own = ownValue(drafts.types, line.key);
  const { choice } = shownChoice(line, drafts);
  const shop = shopTypes(list);
  const newNames = newTypeNames(lines, drafts, list);

  if (choice?.mode === "NEW") {
    const joined = shop.get(labelKey(choice.name));
    if (joined) notes.push(`Joins existing type: ${joined.label}`);
  }
  const mine = newTypeOf(choice, shop, newNames);
  const others = lines.filter((other) => other.key !== line.key);
  if (mine !== null) {
    const sharing = others.filter((other) => newTypeOf(shownChoice(other, drafts).choice, shop, newNames)?.key === mine.key).length;
    if (sharing > 0) notes.push(`Same new type as ${plural(sharing, "other line", "other lines")}`);
  }
  // Renaming a new type that other lines also give (A6): they keep the old name.
  const saved = savedChoice(line);
  if (own !== undefined && saved?.mode === "NEW" && line.joins === undefined) {
    const before = labelKey(saved.name);
    const after = choice === null ? "" : choice.mode === "NEW" ? labelKey(choice.name) : labelKey(choice.label ?? "");
    if (after !== before) {
      const keeping = others.filter((other) => newTypeOf(shownChoice(other, drafts).choice, shop, newNames)?.key === before).length;
      if (keeping > 0) notes.push(`${plural(keeping, "other line uses", "other lines use")} “${saved.name}”. ${keeping === 1 ? "It keeps" : "They keep"} that name.`);
    }
  }
  if (own === undefined && line.duplicateInCatalogue && line.labels[0] !== undefined) {
    notes.push(`Your list has more than one type named “${line.labels[0]}”. This one is used.`);
  }
  if (own === undefined && line.tie !== undefined && line.tie.length > 0) {
    notes.push(`More than one of your types fits this name: ${line.tie.join(", ")}. Choose one.`);
  }
  if (own !== undefined && own.mode === "EXISTING" && isUnfinished(own) && isChanged(line, drafts)) notes.push(ITEM_TYPE_TEXTS.unfinished);
  if (own === undefined && line.metalVariants !== undefined) notes.push(ITEM_TYPE_TEXTS.metalDecides(line.metalVariants));
  // O2: one type the owner picked, for rows of both metals (an automatic match is not the owner's pick).
  const picked = own !== undefined ? !isUnfinished(own) : line.decided === "MAP" || line.decided === "CREATE";
  if (line.bothMetals && picked) notes.push(ITEM_TYPE_TEXTS.bothMetals);
  if (line.ownChoices > 0) {
    notes.push(
      line.ownChoices >= line.rowCount
        ? "Every row of this name has its own type set in the preview, so this line needs no choice."
        : `${plural(line.ownChoices, "row has its own type", "rows have their own type")} set in the preview. ${line.ownChoices === 1 ? "It keeps" : "They keep"} it.`,
    );
  }
  return notes;
}

export type LineFilter = "OPEN" | "ALL" | "NEW" | "AUTO" | "UNSAVED";

/** Whether a line belongs under a filter. */
export function inFilter(line: ItemTypeLine, drafts: Drafts, filter: LineFilter, list: readonly ItemTypeEntry[] = []): boolean {
  switch (filter) {
    case "ALL":
      return true;
    case "OPEN":
      return line.needsType || line.needsMetal;
    case "AUTO":
      return line.decided === "AUTO" && ownValue(drafts.types, line.key) === undefined;
    case "UNSAVED":
      return isChanged(line, drafts) || ownValue(drafts.metals, line.key) !== undefined;
    case "NEW": {
      const { choice } = shownChoice(line, drafts);
      return choice?.mode === "NEW" && !shopTypes(list).has(labelKey(choice.name));
    }
  }
}

/** Search over the line's text, its cleaned name, its type and the name being typed (labelKey: case and spacing do not matter). */
export function matchesSearch(line: ItemTypeLine, drafts: Drafts, query: string): boolean {
  const wanted = labelKey(query);
  if (wanted === "") return true;
  const { choice } = shownChoice(line, drafts);
  const shown = choice === null ? "" : choice.mode === "NEW" ? choice.name : (choice.label ?? "");
  return [line.text, line.cleaned, line.key, line.name ?? "", shown, ...line.labels].some((text) => labelKey(text).includes(wanted));
}

export type SaveResult = { patch: AnswersPatchBody; changes: number } | { problem: string; keys: string[] };

type PurityPair = { itemType: string; metal: Metal };

/**
 * What a Save would send, before its checks: the line answers (the owner's finished changes, and the
 * suggestions of seen lines), the metals of lines that need one, the purity typed for the pairs asked, and
 * the lines whose change is finished but wrong. An unfinished choice is not sent and is not wrong.
 */
function collect(lines: readonly ItemTypeLine[], drafts: Drafts, list: readonly ItemTypeEntry[], seen: ReadonlySet<string>, purityRows: readonly PurityPair[]) {
  const shop = shopTypes(list);
  const newNames = newTypeNames(lines, drafts, list);
  // Maps, never key assignment: a key can be "constructor" or another Object.prototype name (lib/import/ownKey.ts).
  const itemTypes = new Map<string, { action: "MAP" | "CREATE"; label: string }>();
  const suggestions = new Set<string>();
  const metalByType = new Map<string, Metal>();
  const wrong: string[] = [];

  for (const line of lines) {
    const own = ownValue(drafts.types, line.key);
    if (own !== undefined && isChanged(line, drafts)) {
      if (isUnfinished(own)) {
        // Not sent: it stays a draft on its line ("Not finished").
      } else if (choiceProblem(own) !== null) {
        wrong.push(line.key);
      } else if (own.mode === "NEW") {
        itemTypes.set(line.key, { action: "CREATE", label: typeName(own.name) });
      } else if (own.label !== null) {
        const isNew = newTypeOf(own, shop, newNames) !== null;
        itemTypes.set(line.key, { action: isNew ? "CREATE" : "MAP", label: typeName(own.label) });
      }
    } else if (own === undefined && line.needsType && line.suggestedType !== undefined && seen.has(line.key)) {
      itemTypes.set(line.key, { action: "MAP", label: line.suggestedType });
      suggestions.add(line.key);
    }
    const metal = ownValue(drafts.metals, line.key);
    if (line.needsMetal && metal !== undefined) metalByType.set(line.key, metal);
  }
  const typed = purityRows
    .map((pair) => ({ ...pair, purity: (ownValue(drafts.purity, purityKey(pair.itemType, pair.metal)) ?? "").trim() }))
    .filter((pair) => pair.purity !== "");
  return { itemTypes, suggestions, metalByType, wrong, typed };
}

/**
 * The one answers patch a Save sends: every line the owner changed (on any
 * page), the suggestions of lines that were on screen (A12), the metals, and
 * the purity pairs typed. A type of this import picked from the list is sent
 * as a new type under that name (A6: no line ever points at another line).
 * Unfinished choices are left out and stay drafts.
 */
export function buildItemTypesPatch(
  lines: readonly ItemTypeLine[],
  drafts: Drafts,
  list: readonly ItemTypeEntry[],
  seen: ReadonlySet<string>,
  purityRows: readonly PurityPair[],
  stored: FileAnswers,
): SaveResult {
  const { itemTypes, metalByType, wrong, typed } = collect(lines, drafts, list, seen, purityRows);
  if (wrong.length > 0) return { problem: ITEM_TYPE_TEXTS.fixLines, keys: wrong };
  if (typed.some((pair) => !isDecimalText(pair.purity))) return { problem: ITEM_TYPE_TEXTS.purity, keys: [] };

  const patch: AnswersPatchBody = {};
  if (itemTypes.size > 0) patch.itemTypes = Object.fromEntries(itemTypes);
  if (metalByType.size > 0) patch.metalByType = Object.fromEntries(metalByType);
  if (typed.length > 0) {
    // The purity answer is replaced whole on the server: keep the stored pairs, replace the same type and metal.
    const before: PurityAnswer | undefined = stored.purity;
    const kept = before?.mode === "TABLE" ? before.rows.filter((row) => !typed.some((t) => labelKey(t.itemType) === labelKey(row.itemType) && t.metal === row.metal)) : [];
    patch.purity = { mode: "TABLE", rows: [...kept.map((row) => ({ ...row })), ...typed] };
  }
  return { patch, changes: itemTypes.size + metalByType.size + typed.length };
}

/**
 * The owner's unsaved changes, for the leave warning: only what a Save would send (finished, valid type
 * choices, metals of lines that need one, valid purity of the pairs asked). Suggestions are not counted; an
 * unfinished choice, a name that is too long or a purity that is not a number is not either.
 */
export function unsavedCount(lines: readonly ItemTypeLine[], drafts: Drafts, list: readonly ItemTypeEntry[], purityRows: readonly PurityPair[]): number {
  const { itemTypes, suggestions, metalByType, typed } = collect(lines, drafts, list, new Set(), purityRows);
  return itemTypes.size - suggestions.size + metalByType.size + typed.filter((pair) => isDecimalText(pair.purity)).length;
}

/**
 * The drafts left after a Save went through: what it sent is now saved and leaves the drafts; what it did
 * not send (an unfinished choice) stays, on screen and in this tab's storage.
 */
export function draftsAfterSave(drafts: Drafts, sent: AnswersPatchBody): Drafts {
  const sentTypes = new Set(Object.keys(sent.itemTypes ?? {}));
  const sentMetals = new Set(Object.keys(sent.metalByType ?? {}));
  const sentPurity = new Set(sent.purity?.mode === "TABLE" ? sent.purity.rows.map((row) => purityKey(row.itemType, row.metal)) : []);
  const keep = <T>(map: Readonly<Record<string, T>>, gone: ReadonlySet<string>) => Object.fromEntries(Object.entries(map).filter(([key]) => !gone.has(key)));
  return { types: keep(drafts.types, sentTypes), metals: keep(drafts.metals, sentMetals), purity: keep(drafts.purity, sentPurity) };
}

/** No draft at all. */
export const isEmptyDrafts = (drafts: Drafts): boolean =>
  Object.keys(drafts.types).length === 0 && Object.keys(drafts.metals).length === 0 && Object.keys(drafts.purity).length === 0;
