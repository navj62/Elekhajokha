// lib/import/stage/metal.ts
//
// Gold or silver, read from a metal cell or from the words of an item name
// (docs/import-feature.md §3 "Metal"). Never guessed: no word, or both
// metals named, gives null and the owner is asked per item type.

import { cleanText } from "../normalize/result";
import type { Metal } from "./types";

const GOLD_WORDS = ["gold", "sona", "sone", "सोना", "सोने", "स्वर्ण"];
const SILVER_WORDS = ["silver", "chandi", "chaandi", "चांदी", "चाँदी", "चान्दी"];

const WORD_TO_METAL = new Map<string, Metal>();
for (const word of GOLD_WORDS) WORD_TO_METAL.set(word.normalize("NFC"), "GOLD");
for (const word of SILVER_WORDS) WORD_TO_METAL.set(word.normalize("NFC"), "SILVER");

/** Lower case, NFC, without surrounding punctuation: "Gold," -> "gold". */
export function wordKey(word: string): string {
  return word
    .normalize("NFC")
    .toLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
}

export function metalOfWord(word: string): Metal | null {
  return WORD_TO_METAL.get(wordKey(word)) ?? null;
}

/** The metal named in a text, or null when none or both are named. */
export function detectMetal(text: string): Metal | null {
  const found = new Set<Metal>();
  for (const word of cleanText(text).split(/[\s/,+&-]+/)) {
    const metal = metalOfWord(word);
    if (metal) found.add(metal);
  }
  const [only] = [...found];
  return found.size === 1 && only ? only : null;
}
