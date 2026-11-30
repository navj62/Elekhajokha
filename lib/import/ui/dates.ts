// lib/import/ui/dates.ts
//
// Calendar dates for the import screens as "YYYY-MM-DD" text. Built from the
// local year, month and day, never from toISOString(): in India (UTC+5:30) the
// UTC date is the previous day until 05:30, so toISOString() would send the
// wrong day for anything picked early in the morning.

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The local calendar day of a Date as YYYY-MM-DD. */
export function toYmd(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written as YYYY-MM-DD (checked without any time zone). */
export function isYmd(text: string): boolean {
  const match = YMD.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** A staged value as the date picker's value: a YYYY-MM-DD string, or "" when it is not one. */
export function pickerValue(value: unknown): string {
  return typeof value === "string" && isYmd(value) ? value : "";
}

/** "30 Nov 2026" for a YYYY-MM-DD text, read as a calendar day (no time zone). */
export function formatYmd(text: string): string {
  if (!isYmd(text)) return text;
  const [year, month, day] = text.split("-").map(Number);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${day} ${names[(month ?? 1) - 1]} ${year}`;
}

/** An ISO timestamp from the server as the owner's local date and time. */
export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}
