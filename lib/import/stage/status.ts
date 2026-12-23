// lib/import/stage/status.ts
//
// Pledge status (docs/import-feature.md §3 "Status"): the status column when
// the row has a value; otherwise RELEASED if a release date is present, else
// ACTIVE. OVERDUE is never produced. Also reads compounding-period words.

import { cleanText } from "../normalize/result";
import { ownValue } from "../ownKey";
import type { Compounding, StagedStatus } from "./types";

const STATUS_WORDS: Record<string, StagedStatus> = {
  active: "ACTIVE",
  open: "ACTIVE",
  "चालू": "ACTIVE",
  released: "RELEASED",
  closed: "RELEASED",
  redeemed: "RELEASED",
  "छुड़ाया": "RELEASED",
  "बंद": "RELEASED",
  sold: "SOLD",
  "बिका": "SOLD",
};

export { STATUS_OPTIONS } from "./options";

export function statusKey(text: string): string {
  return cleanText(text).normalize("NFC").toLowerCase();
}

/** A status cell's meaning, or null when the word is not known (the owner is asked once per word). */
export function readStatusWord(text: string): StagedStatus | null {
  return ownValue(STATUS_WORDS, statusKey(text)) ?? null;
}

export function deriveStatus(hasReleaseDate: boolean): StagedStatus {
  return hasReleaseDate ? "RELEASED" : "ACTIVE";
}

const COMPOUNDING_WORDS: Record<string, Compounding> = {
  monthly: "MONTHLY",
  "मासिक": "MONTHLY",
  halfyearly: "HALFYEARLY",
  "half-yearly": "HALFYEARLY",
  "half yearly": "HALFYEARLY",
  "छमाही": "HALFYEARLY",
  yearly: "YEARLY",
  annual: "YEARLY",
  annually: "YEARLY",
  "वार्षिक": "YEARLY",
  "सालाना": "YEARLY",
};

/** Known words become the enum value; anything else is passed on for the schema to reject. */
export function readCompounding(text: string): string {
  const key = statusKey(text);
  return ownValue(COMPOUNDING_WORDS, key) ?? key.toUpperCase();
}
