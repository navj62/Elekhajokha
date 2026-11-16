// lib/import/review/limits.ts
//
// Per-shop daily limits (docs/import-feature.md §3), counted from Import rows:
// no Redis in this project. "Day" is the IST calendar day.

export const DAILY_UPLOAD_LIMIT = 10;
export const DAILY_AI_LIMIT = 5;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The instant today's IST calendar day began. */
export function istDayStart(now: Date): Date {
  const shifted = now.getTime() + IST_OFFSET_MS;
  return new Date(shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) - IST_OFFSET_MS);
}
