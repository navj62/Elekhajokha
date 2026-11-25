// lib/import/stage/itemType.ts
//
// Item type from the item text (docs/import-feature.md §3 "Item description").
// The text is cleaned (metal word, digits and bracket codes removed), pair
// words are ignored and common jewellery words are read the same in Hindi,
// English and transliteration. The result is compared with the shop's
// catalogue, whose labels are cleaned the same way. What stays unmatched goes
// into the "Item setup" table, one line per distinct text.

import { cleanText, toAsciiDigits } from "../normalize/result";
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
 * The form in which two item type labels are compared, everywhere: staging,
 * the catalogue lookup and the commit. Case, spacing and the Unicode form
 * (कड़ी with one or two code points) do not matter.
 */
export function labelKey(label: string): string {
  return label.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The catalogue label written exactly like `label` (labelKey), or null. */
export function findLabel(label: string, catalogue: readonly CatalogueItemType[]): string | null {
  const wanted = labelKey(label);
  if (wanted === "") return null;
  return catalogue.find((type) => labelKey(type.label) === wanted)?.label ?? null;
}

/** Among labels that mean the same type, the one for this metal; else the one that names no metal. */
function pickByMetal(labels: readonly string[], metal: Metal | null): string | null {
  const plain = labels.find((label) => detectMetal(label) === null) ?? null;
  if (metal === null) return plain;
  return labels.find((label) => detectMetal(label) === metal) ?? plain;
}

/**
 * The catalogue label for an item text, or null. Labels are cleaned like the
 * text, so "Silver Chain" and "Gold Chain" both mean "chain"; the item's
 * metal chooses between them. A label that names another metal never matches.
 */
export function matchCatalogue(
  text: string,
  catalogue: readonly CatalogueItemType[],
  metal: Metal | null = null,
): string | null {
  const key = typeKey(text);
  if (key === "") return null;
  return pickByMetal(
    catalogue.filter((type) => typeKey(type.label) === key).map((type) => type.label),
    metal,
  );
}

/**
 * A type to pre-select in the Item setup table: when exactly one catalogue
 * type is named by a word of the text ("लेडीज अंगूठी" -> Ring), or hinted by
 * one ("Tops" -> Earrings). Only a suggestion: the owner confirms it.
 */
export function suggestType(
  text: string,
  catalogue: readonly CatalogueItemType[],
  metal: Metal | null = null,
): string | null {
  const words = new Set(typeWords(text));
  for (const word of [...words]) {
    const hint = SUGGESTED_AS[word];
    if (hint !== undefined) words.add(hint);
  }
  const byKey = new Map<string, string[]>();
  for (const type of catalogue) {
    const key = typeKey(type.label);
    if (key === "" || key.includes(" ") || !words.has(key)) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), type.label]);
  }
  if (byKey.size !== 1) return null;
  const [labels] = [...byKey.values()];
  return labels ? pickByMetal(labels, metal) : null;
}
