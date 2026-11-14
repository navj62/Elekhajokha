// lib/import/stage/duration.ts
//
// Loan period -> durationMonths (docs/import-feature.md §3 "Duration in days").
// A column whose header says दिन / days / din holds days. Days become months
// with the interest engine's plain-days steps: whole 30-day months, then a
// leftover of up to 2 days adds 0, up to 15 adds 0.5, more adds 1; minimum 0.5.
// Integer math only.

import { cleanText, toAsciiDigits } from "../normalize/result";

const DAY_WORDS = new Set(["दिन", "दिनों", "दिवस", "day", "days", "din"]);

function headerWords(header: string): string[] {
  return cleanText(header)
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean);
}

/** True when the header names days. A number in the header is not looked at. */
export function isDayColumn(header: string): boolean {
  return headerWords(header).some((word) => DAY_WORDS.has(word));
}

/** The whole number written in a header ("अवधि (१५ दिन)" -> 15), or null. Only 2 or more counts. */
export function headerNumber(header: string): number | null {
  const numbers = toAsciiDigits(cleanText(header)).match(/\d+/g) ?? [];
  if (numbers.length !== 1) return null;
  const n = Number(numbers[0]);
  return Number.isSafeInteger(n) && n >= 2 && n <= 366 ? n : null;
}

/**
 * True when every value is a whole number from 1 to 12 (blank and 0 cells are
 * skipped). Such a column could be days or months, so the owner is asked.
 */
export function allSmallCounts(values: readonly (string | null)[]): boolean {
  const filled = values.filter((v): v is string => v !== null && !/^0+(?:\.0+)?$/.test(v));
  return filled.length > 0 && filled.every((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 12);
}

/** Whole days -> months as text ("45" days -> "1.5"). `days` must be a positive whole number. */
export function daysToMonths(days: number): string {
  const whole = Math.floor(days / 30);
  const left = days % 30;
  const halves = whole * 2 + (left <= 2 ? 0 : left <= 15 ? 1 : 2);
  const total = Math.max(1, halves);
  return total % 2 === 0 ? String(total / 2) : `${(total - 1) / 2}.5`;
}
