// Dates on the import screens are built from the local calendar day, never
// from toISOString(). Run under Asia/Kolkata (UTC+5:30), where the two differ
// between 00:00 and 05:30.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatYmd, isYmd, pickerValue, toYmd } from "../../../lib/import/ui/dates";

let previousTz: string | undefined;

beforeAll(() => {
  previousTz = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
});

afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

describe("toYmd under Asia/Kolkata", () => {
  it("a date picked at 00:30 IST stays on its own day (toISOString would give the day before)", () => {
    const earlyMorning = new Date(2026, 10, 30, 0, 30);
    expect(earlyMorning.getTimezoneOffset()).toBe(-330);
    expect(earlyMorning.toISOString().slice(0, 10)).toBe("2026-11-29");
    expect(toYmd(earlyMorning)).toBe("2026-11-30");
  });

  it("first and last minutes of a day, a year boundary and a leap day", () => {
    expect(toYmd(new Date(2026, 0, 1, 0, 0))).toBe("2026-01-01");
    expect(toYmd(new Date(2025, 11, 31, 23, 59))).toBe("2025-12-31");
    expect(toYmd(new Date(2028, 1, 29, 5, 29))).toBe("2028-02-29");
  });
});

describe("isYmd and friends", () => {
  it("only real calendar dates written YYYY-MM-DD", () => {
    for (const ok of ["2026-11-30", "2028-02-29", "1990-01-01"]) expect(isYmd(ok)).toBe(true);
    for (const bad of ["2026-02-29", "2026-13-01", "2026-00-10", "2026-11-31", "30-11-2026", "2026-1-5", "", "2026-11-30T00:00:00Z"]) {
      expect(isYmd(bad)).toBe(false);
    }
  });

  it("pickerValue takes only a YYYY-MM-DD string", () => {
    expect(pickerValue("2026-11-30")).toBe("2026-11-30");
    expect(pickerValue(45000)).toBe("");
    expect(pickerValue("30/11/2026")).toBe("");
    expect(pickerValue(null)).toBe("");
  });

  it("formatYmd reads the text as a calendar day, with no time zone shift", () => {
    expect(formatYmd("2026-11-30")).toBe("30 Nov 2026");
    expect(formatYmd("2026-01-01")).toBe("1 Jan 2026");
    expect(formatYmd("not a date")).toBe("not a date");
  });
});
