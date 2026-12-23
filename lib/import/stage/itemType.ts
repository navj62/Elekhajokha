// lib/import/stage/itemType.ts
//
// Item type from the item text (docs/import-feature.md §3 "Item description").
// The text is cleaned (metal word, digits and bracket codes removed), pair
// words are ignored and common jewellery words are read the same in Hindi,
// English and transliteration. The result is compared with the shop's
// catalogue, whose labels are cleaned the same way. What stays unmatched goes
// into the "Item setup" table, one line per distinct text.

import { cleanText, toAsciiDigits } from "../normalize/result";
import { ownValue } from "../ownKey";
import { detectMetal, metalOfWord } from "./metal";
import type { CatalogueItemType, Metal } from "./types";

/**
 * The same jewellery word in Hindi, English and transliteration. The key is
 * the form used for comparing; it is never shown or stored.
 */
const SYNONYMS: Record<string, string[]> = {
  anklet: ["anklet", "anklets", "payal", "payel", "पायल"],
  chain: ["chain", "chains", "चैन", "चेन"],
  tops: ["tops", "टॉप्स", "टाप्स"],
  kada: ["kada", "kara", "कड़ा", "कड़े"],
  earrings: ["earring", "earrings", "एरिंग", "इयररिंग", "बाली", "बालियां", "bali"],
  ring: ["ring", "rings", "अंगूठी", "anguthi"],
  mangalsutra: ["mangalsutra", "मंगलसूत्र"],
  hasli: ["hasli", "hansli", "हंसली", "हसली"],
  necklace: ["necklace", "necklaces", "नेकलेस", "हार", "haar"],
  bangles: ["bangle", "bangles", "चूड़ी", "चूड़ियां", "chudi"],
  bracelet: ["bracelet", "bracelets", "ब्रेसलेट"],
  pendant: ["pendant", "pendants", "पेंडेंट", "लॉकेट", "locket"],
};

/**
 * A word that is not a catalogue type but is normally sold as one (owner
 * rule: tops / टॉप्स are earrings). Only ever a suggestion in the Item setup
 * table, which the owner confirms; never a match. Keys and values are
 * SYNONYMS keys.
 */
const SUGGESTED_AS: Record<string, string> = { tops: "earrings" };

/** Words that say "a pair". Ignored for matching only; they never change the quantity. */
const PAIR_WORDS = ["जोड़ी", "जोड़ा", "jodi", "jodee", "joda", "pair", "pairs"];

/** Lower case, without the nukta, without punctuation at the ends: "कड़ा" and "कडा" compare equal. */
function wordForm(word: string): string {
  return word
    .normalize("NFD")
    .replace(/़/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
}

const CANONICAL = new Map<string, string>();
for (const [canonical, words] of Object.entries(SYNONYMS)) {
  for (const word of words) CANONICAL.set(wordForm(word), canonical);
}
const PAIR = new Set(PAIR_WORDS.map(wordForm));

/**
 * "चांदी चैन १" -> "चैन", "gold chain" -> "chain", "Payal (N)" -> "Payal".
 * Removes bracket codes, metal words and numbers; keeps the rest as written.
 */
export function cleanItemText(text: string): string {
  const withoutBrackets = cleanText(text)
    .normalize("NFC")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  const words = withoutBrackets.split(/\s+/).filter((word) => {
    if (word === "") return false;
    if (metalOfWord(word)) return false;
    return !/^[\d.,/x×-]+$/i.test(toAsciiDigits(word));
  });
  return words
    .join(" ")
    .replace(/^[\s\-–—:,.]+|[\s\-–—:,]+$/g, "")
    .trim();
}

/** The words of a cleaned text in comparing form: synonyms merged, pair words dropped. */
function typeWords(text: string): string[] {
  return cleanItemText(text)
    .split(/\s+/)
    .map(wordForm)
    .filter((word) => word !== "" && !PAIR.has(word))
    .map((word) => CANONICAL.get(word) ?? word);
}

/**
 * Key that identifies an item type text: "टॉप्स जोड़ी १", "Tops jodi 1" and
 * "tops" all give "tops". Used to match the catalogue and to key the answers.
 */
export function typeKey(text: string): string {
  return typeWords(text).join(" ");
}

/** A cell that reads like several items: "Ring, Chain", "चैन + अंगूठी", "payal & kada", "चैन और अंगूठी". */
export function looksLikeSeveralItems(text: string): boolean {
  return /[,+&]|(?:^|\s)और(?:\s|$)/.test(cleanText(text).replace(/\([^)]*\)/g, " "));
}

/**
 * The spelling an item type name is stored and shown in: unusual spaces made
 * plain, Unicode NFC, inner whitespace collapsed to one space, trimmed. Used
 * for every name the owner types and every name the import creates.
 */
export function typeName(label: string): string {
  return cleanText(label).normalize("NFC").replace(/\s+/g, " ").trim();
}

/**
 * The form in which two item type labels are compared, everywhere: staging,
 * the catalogue lookup, the screens, the commit and undo. Case, spacing and
 * the Unicode form (कड़ी with one or two code points) do not matter. The one
 * comparison of type names: never compare labels any other way.
 */
export function labelKey(label: string): string {
  return typeName(label).toLowerCase();
}

/** The shop's catalogue with each name once (labelKey), and the names it holds more than once. */
export type CatalogueIndex = {
  /** The types used, in catalogue order: one per labelKey. */
  types: CatalogueItemType[];
  /** labelKey → the type used for it. */
  byKey: ReadonlyMap<string, CatalogueItemType>;
  /** labelKeys written more than once in the catalogue ("Nath Set" and "Nath  Set"). */
  duplicates: ReadonlySet<string>;
};

/**
 * One type per name. When the catalogue writes a name more than once, the
 * standard type is used, else the first in the order given: callers read the
 * catalogue oldest first (createdAt, then id), so the choice is the same on
 * every run, in staging and in the commit.
 */
export function indexCatalogue(catalogue: readonly CatalogueItemType[]): CatalogueIndex {
  const ordered = [...catalogue.filter((type) => type.isDefault), ...catalogue.filter((type) => !type.isDefault)];
  const byKey = new Map<string, CatalogueItemType>();
  const duplicates = new Set<string>();
  const types: CatalogueItemType[] = [];
  for (const type of ordered) {
    const key = labelKey(type.label);
    if (key === "") continue;
    if (byKey.has(key)) {
      duplicates.add(key);
      continue;
    }
    byKey.set(key, type);
    types.push(type);
  }
  return { types, byKey, duplicates };
}

/** The catalogue label written like `label` (labelKey), or null. A name the catalogue holds twice gives the type indexCatalogue uses. */
export function findLabel(label: string, catalogue: readonly CatalogueItemType[]): string | null {
  const wanted = labelKey(label);
  if (wanted === "") return null;
  return indexCatalogue(catalogue).byKey.get(wanted)?.label ?? null;
}

/** A text as spelled, for telling apart catalogue types that mean the same: bracket codes, metal words, numbers and pair words left out. */
function spelling(text: string): string {
  return labelKey(
    cleanItemText(text)
      .split(/\s+/)
      .filter((word) => !PAIR.has(wordForm(word)))
      .join(" "),
  );
}

/** The catalogue's answer for an item text: one label, several that fit equally (a tie), or nothing. */
export type CatalogueMatch = { label: string } | { tie: string[] } | null;

/**
 * Among labels that mean the same type: the one for this metal, else the one
 * that names no metal. When several are left, the one spelled like the text
 * ("payal" → "Payal" rather than "Anklet"); otherwise nothing is guessed: a tie.
 */
function pickLabel(labels: readonly string[], metal: Metal | null, text: string): CatalogueMatch {
  const plain = labels.filter((label) => detectMetal(label) === null);
  const named = metal === null ? [] : labels.filter((label) => detectMetal(label) === metal);
  const level = named.length > 0 ? named : plain;
  if (level.length === 0) return null;
  if (level.length === 1) return { label: level[0] as string };
  const wanted = spelling(text);
  const exact = level.filter((label) => spelling(label) === wanted);
  return exact.length === 1 ? { label: exact[0] as string } : { tie: [...level] };
}

/**
 * The catalogue match for an item text. Labels are cleaned like the text, so
 * "Silver Chain" and "Gold Chain" both mean "chain"; the item's metal chooses
 * between them. A label that names another metal never matches. Two types that
 * still fit equally ("Anklet" and a shop's "Payal" for "पायल") are a tie.
 */
export function catalogueMatch(
  text: string,
  catalogue: readonly CatalogueItemType[],
  metal: Metal | null = null,
): CatalogueMatch {
  return catalogueMatcher(catalogue).match(text, metal);
}

/**
 * catalogueMatch and suggestType for many texts against one catalogue: the
 * catalogue is indexed once. The only implementation of both.
 */
export function catalogueMatcher(catalogue: readonly CatalogueItemType[]) {
  const index = indexCatalogue(catalogue);
  const byTypeKey = new Map<string, string[]>();
  for (const type of index.types) {
    const key = typeKey(type.label);
    if (key !== "") byTypeKey.set(key, [...(byTypeKey.get(key) ?? []), type.label]);
  }
  return {
    index,
    match(text: string, metal: Metal | null = null): CatalogueMatch {
      const key = typeKey(text);
      return key === "" ? null : pickLabel(byTypeKey.get(key) ?? [], metal, text);
    },
    /**
     * Owner decision O3: the gold and the silver type of one name, when they are the only types that fit
     * the text (exactly one of each, no type without a metal word). Null otherwise.
     */
    metalVariants(text: string): { GOLD: string; SILVER: string } | null {
      const key = typeKey(text);
      const labels = key === "" ? [] : (byTypeKey.get(key) ?? []);
      const gold = labels.filter((label) => detectMetal(label) === "GOLD");
      const silver = labels.filter((label) => detectMetal(label) === "SILVER");
      if (gold.length !== 1 || silver.length !== 1 || gold.length + silver.length !== labels.length) return null;
      return { GOLD: gold[0] as string, SILVER: silver[0] as string };
    },
    suggest(text: string, metal: Metal | null = null): string | null {
      const words = new Set(typeWords(text));
      for (const word of [...words]) {
        const hint = ownValue(SUGGESTED_AS, word);
        if (hint !== undefined) words.add(hint);
      }
      // Only one-word types: a word of the text names them.
      const named = [...words].filter((word) => byTypeKey.has(word));
      if (named.length !== 1) return null;
      const match = pickLabel(byTypeKey.get(named[0] as string) ?? [], metal, text);
      return match !== null && "label" in match ? match.label : null;
    },
  };
}

/** The catalogue label for an item text, or null (no match, or a tie). */
export function matchCatalogue(
  text: string,
  catalogue: readonly CatalogueItemType[],
  metal: Metal | null = null,
): string | null {
  const match = catalogueMatch(text, catalogue, metal);
  return match !== null && "label" in match ? match.label : null;
}

/**
 * A type to pre-select on the Item types step: when exactly one catalogue
 * type is named by a word of the text ("लेडीज अंगूठी" -> Ring), or hinted by
 * one ("Tops" -> Earrings). Only a suggestion: the owner confirms it. None
 * when two catalogue types fit equally.
 */
export function suggestType(
  text: string,
  catalogue: readonly CatalogueItemType[],
  metal: Metal | null = null,
): string | null {
  return catalogueMatcher(catalogue).suggest(text, metal);
}
