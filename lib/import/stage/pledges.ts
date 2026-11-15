// lib/import/stage/pledges.ts
//
// Pledges from the rows: grouping by layout, and the pledge-level fields
// (dates, amount, rate, compounding, status, duration). File-wide facts are
// worked out once in `pledgeSetup`, so their questions are asked once.

import { FIELD_KEYS } from "../ai/fields";
import { type DateOrder, detectDateOrder, normalizeDate } from "../normalize/dates";
import { type RateUnit, applyRateUnit, detectRateUnit, normalizeRate } from "../normalize/interestRate";
import { trimDecimal } from "../normalize/decimal";
import { normalizeNumber } from "../normalize/numbers";
import { cleanText, isEmptyCell, isIssue } from "../normalize/result";
import { normalizeText } from "../normalize/text";
import { type TableRow, cellText } from "../parse";
import type { ImportIssue } from "../types";
import { isPlainCounter } from "./columns";
import type { OpenLines } from "./customers";
import { allSmallCounts, daysToMonths, headerNumber, isDayColumn } from "./duration";
import { type ItemDraft, buildItem } from "./items";
import { type Draft, type Run, ask, cell, column, edited, fileCell, has, hasFor, header, httpsOrDrop, newDraft, take } from "./run";
import { STATUS_OPTIONS, deriveStatus, readCompounding, readStatusWord, statusKey } from "./status";
import type { StageLayout } from "./types";

export type PledgeDraft = Draft & {
  rowRef: string;
  pledgeRef: string;
  customerRef: string;
  rowNumbers: number[];
  items: ItemDraft[];
};

/** An item row that belongs to no pledge (see StagedUnplacedItem). */
export type UnplacedDraft = { item: ItemDraft; pledgeRef: string; candidates: { rowRef: string; customerRef: string }[] };

type DurationMode = "NONE" | "MONTHS" | "DAYS" | "PERIODS" | "SKIP" | "ASK";

export type PledgeSetup = {
  /** The file has a real pledge number column (mapped, and not a 1, 2, 3 counter). */
  refUsable: boolean;
  dateOrder: Record<"pledgeDate" | "releaseDate", DateOrder | "ASK" | undefined>;
  /** null = the unit question is open. */
  rateUnit: RateUnit | null;
  hasRateColumn: boolean;
  duration: { mode: DurationMode; periodDays: number | null };
};

const DATE_ORDER_OPTIONS = ["Day first (31/12/2025)", "Month first (12/31/2025)"];

function numberText(value: unknown): string | null {
  const result = normalizeNumber(value, { rowRef: "", field: "" });
  return isIssue(result) ? null : result.value;
}

/** The pledge number column is mapped and is not a plain 1, 2, 3 counter. */
function pledgeRefUsable(run: Run): boolean {
  return has(run, "pledge.pledgeRef") && !isPlainCounter(column(run, "pledge.pledgeRef"));
}

/**
 * A pledge date or amount in a form that compares equal however it is
 * written: an ISO date, a decimal without trailing zeros ("5,000.00" ->
 * "5000"). "" when blank. A value that cannot be normalized yet (a date whose
 * day/month order is still asked, a bad number) compares by its text.
 */
function comparable(run: Run, setup: PledgeSetup, row: TableRow, field: "pledgeDate" | "loanAmount"): string {
  const raw = cell(run, row, `pledge.${field}`);
  if (isEmptyCell(raw)) return "";
  const ctx = { rowRef: "", field };
  if (field === "loanAmount") {
    const result = normalizeNumber(raw, ctx);
    if (!isIssue(result) && result.value !== null) return trimDecimal(result.value);
  } else {
    const order = setup.dateOrder.pledgeDate;
    const result = normalizeDate(raw, ctx, order === "ASK" ? undefined : order, run.now);
    if (!isIssue(result) && result.value !== null) return result.value;
  }
  return `text:${cellText(raw)}`;
}

/**
 * Row number -> pledge number as written, for a one-row-per-item file with a
 * usable pledge number column. Empty for every other layout.
 */
export function rowPledgeNumbers(run: Run, layout: StageLayout): Map<number, string> {
  const out = new Map<number, string>();
  if (layout !== "ROW_PER_ITEM" || !pledgeRefUsable(run)) return out;
  for (const row of run.rows) {
    const text = cellText(cell(run, row, "pledge.pledgeRef"));
    if (text !== "") out.set(row.rowNumber, text);
  }
  return out;
}

export function pledgeSetup(run: Run): PledgeSetup {
  const refUsable = pledgeRefUsable(run);
  if (has(run, "pledge.pledgeRef") && !refUsable) {
    run.notices.set("COUNTER_IGNORED", {
      kind: "COUNTER_IGNORED",
      message: `The column "${header(run, "pledge.pledgeRef")}" is a running number (1, 2, 3 ...), so it is not used as the pledge number.`,
      rowNumbers: [],
    });
  }

  const dateOrder: PledgeSetup["dateOrder"] = { pledgeDate: undefined, releaseDate: undefined };
  for (const field of ["pledgeDate", "releaseDate"] as const) {
    if (!has(run, `pledge.${field}`)) continue;
    const found = detectDateOrder(column(run, `pledge.${field}`));
    if (found.status === "DMY" || found.status === "MDY") dateOrder[field] = found.status;
    else if (found.status !== "NOT_NEEDED") dateOrder[field] = run.answers.dateOrder?.[field] ?? "ASK";
  }

  const detected = has(run, "pledge.interestRate")
    ? detectRateUnit(column(run, "pledge.interestRate"))
    : { status: "NONE" as const };
  // An entirely empty column was already dropped (withoutEmptyColumns). A column with
  // something in it counts as present even if no cell is a usable rate: those are row errors.
  const hasRateColumn = has(run, "pledge.interestRate");
  const rateUnit = detected.status === "ASK" ? (run.answers.rateUnit ?? null) : "YEARLY";

  const duration: PledgeSetup["duration"] = { mode: "NONE", periodDays: null };
  if (has(run, "pledge.durationMonths")) {
    const head = header(run, "pledge.durationMonths");
    if (!isDayColumn(head)) duration.mode = "MONTHS";
    else if (!allSmallCounts(column(run, "pledge.durationMonths").map(numberText))) duration.mode = "DAYS";
    else {
      duration.periodDays = headerNumber(head);
      const answer = run.answers.duration;
      duration.mode = answer === undefined || (answer === "PERIODS" && duration.periodDays === null) ? "ASK" : answer;
    }
  }
  return { refUsable, dateOrder, rateUnit, hasRateColumn, duration };
}

function readDate(run: Run, setup: PledgeSetup, pledge: PledgeDraft, row: TableRow, field: "pledgeDate" | "releaseDate"): boolean {
  if (!hasFor(run, row, `pledge.${field}`)) return false;
  const raw = cell(run, row, `pledge.${field}`);
  pledge.raw[field] = fileCell(run, row, `pledge.${field}`);
  const order = setup.dateOrder[field];
  const result = normalizeDate(raw, { rowRef: pledge.rowRef, field }, order === "ASK" ? undefined : order, run.now);
  if (order === "ASK" && isIssue(result) && result.kind === "question") {
    pledge.pending.add(field);
    ask(run, {
      id: `DATE_ORDER:${field}`,
      kind: "DATE_ORDER",
      field: `pledge.${field}`,
      message: `The dates in "${header(run, `pledge.${field}`)}" can be read as day/month or month/day. Which is it?`,
      options: DATE_ORDER_OPTIONS,
      subject: field,
    });
    return true;
  }
  return take(pledge, field, result) !== null || isIssue(result);
}

function readRate(run: Run, setup: PledgeSetup, pledge: PledgeDraft, row: TableRow): void {
  // An edited rate is percent per year, whatever unit the column is in.
  const isEdit = edited(run, row, "pledge.interestRate");
  if (!setup.hasRateColumn && !isEdit) {
    if (run.answers.interestRate !== undefined) pledge.data.interestRate = run.answers.interestRate;
    else {
      pledge.pending.add("interestRate");
      ask(run, {
        id: "MISSING_RATE",
        kind: "MISSING_RATE",
        field: "pledge.interestRate",
        message: "The file has no interest rate. What is the rate, in percent per year, for these pledges?",
      });
    }
    return;
  }
  const ctx = { rowRef: pledge.rowRef, field: "interestRate" };
  if (setup.hasRateColumn) pledge.raw.interestRate = fileCell(run, row, "pledge.interestRate");
  const rate = normalizeRate(cell(run, row, "pledge.interestRate"), ctx);
  if (isIssue(rate)) {
    pledge.issues.push(rate);
    return;
  }
  const unit = isEdit ? "YEARLY" : setup.rateUnit;
  if (unit === null) {
    pledge.pending.add("interestRate");
    ask(run, {
      id: "RATE_UNIT",
      kind: "RATE_UNIT",
      field: "pledge.interestRate",
      message: "The interest rates in the file are small. Are they per month or per year?",
      options: ["Per month", "Per year"],
    });
    return;
  }
  if (rate.value !== null) take(pledge, "interestRate", applyRateUnit(rate.value, unit, ctx));
}

function readCompoundingFields(run: Run, pledge: PledgeDraft, row: TableRow): void {
  const allow = cell(run, row, "pledge.allowCompounding");
  if (!isEmptyCell(allow)) pledge.data.allowCompounding = allow;

  if (hasFor(run, row, "pledge.compoundingDuration")) {
    const raw = cell(run, row, "pledge.compoundingDuration");
    if (!isEmptyCell(raw)) pledge.data.compoundingDuration = readCompounding(String(raw));
    return;
  }
  const answer = run.answers.compounding;
  if (answer === undefined) {
    pledge.pending.add("compoundingDuration");
    ask(run, {
      id: "COMPOUNDING",
      kind: "COMPOUNDING",
      field: "pledge.compoundingDuration",
      message: "The file does not say how interest compounds. Does interest compound, and how often?",
      options: ["No compounding (simple interest)", "Monthly", "Half-yearly", "Yearly"],
    });
    return;
  }
  pledge.data.compoundingDuration = answer.compoundingDuration;
  if (!hasFor(run, row, "pledge.allowCompounding")) pledge.data.allowCompounding = answer.allowCompounding;
}

function readStatus(run: Run, pledge: PledgeDraft, row: TableRow, hasReleaseDate: boolean): void {
  const raw = cell(run, row, "pledge.status");
  if (isEmptyCell(raw)) {
    pledge.data.status = deriveStatus(hasReleaseDate);
    return;
  }
  const key = statusKey(String(raw));
  const status = readStatusWord(String(raw)) ?? run.answers.statusValues?.[key];
  if (status !== undefined) {
    pledge.data.status = status;
    return;
  }
  // Staged with the derived status meanwhile, so no false "ACTIVE with a release date" error appears.
  pledge.data.status = deriveStatus(hasReleaseDate);
  pledge.pending.add("status");
  ask(run, {
    id: `STATUS_VALUE:${key}`,
    kind: "STATUS_VALUE",
    field: "pledge.status",
    message: `What does the status "${cleanText(String(raw))}" mean?`,
    options: STATUS_OPTIONS,
    subject: key,
  });
}

function readDuration(run: Run, setup: PledgeSetup, pledge: PledgeDraft, row: TableRow): void {
  // An edited period is in months, whatever the column counts.
  const mode = edited(run, row, "pledge.durationMonths") ? "MONTHS" : setup.duration.mode;
  const { periodDays } = setup.duration;
  if (mode === "NONE" || mode === "SKIP") return;
  const raw = cell(run, row, "pledge.durationMonths");
  const ctx = { rowRef: pledge.rowRef, field: "durationMonths" };
  const number = normalizeNumber(raw, ctx);
  if (isIssue(number)) {
    pledge.issues.push(number);
    return;
  }
  // A blank or zero period means "not recorded".
  if (number.value === null || Number(number.value) === 0) return;

  if (mode === "ASK") {
    const head = header(run, "pledge.durationMonths");
    ask(run, {
      id: "DURATION",
      kind: "DURATION",
      field: "pledge.durationMonths",
      message: `The values in "${head}" are all between 1 and 12. What do they count?`,
      options: [
        ...(periodDays === null ? [] : [`Periods of ${periodDays} days`]),
        "Days",
        "Months",
        "Do not import this column",
      ],
    });
    return;
  }
  if (mode === "MONTHS") {
    pledge.data.durationMonths = number.value;
    return;
  }
  if (!/^\d+$/.test(number.value)) {
    pledge.issues.push({ ...ctx, kind: "error", message: "Enter a whole number of days" });
    return;
  }
  const days = Number(number.value) * (mode === "PERIODS" ? (periodDays ?? 1) : 1);
  pledge.data.durationMonths = daysToMonths(days);
}

function buildPledge(
  run: Run,
  setup: PledgeSetup,
  rows: readonly TableRow[],
  pledgeRef: string,
  customerRef: string,
  /** The rows are held together only provisionally (an open "same person?" line): its check covers any contradiction. */
  provisional: boolean,
): PledgeDraft {
  const first = rows[0] as TableRow;
  const pledge: PledgeDraft = {
    ...newDraft(),
    rowRef: `pledge:${first.rowNumber}`,
    pledgeRef,
    customerRef,
    rowNumbers: rows.map((row) => row.rowNumber),
    items: rows.filter((row) => run.changes.exclusions?.get(row.rowNumber) !== "ITEM").map((row) => buildItem(run, row)),
  };
  pledge.data.customerRef = customerRef;
  pledge.data.pledgeRef = pledgeRef;
  const ctx = (field: string) => ({ rowRef: pledge.rowRef, field });

  readDate(run, setup, pledge, first, "pledgeDate");
  const hasReleaseDate = readDate(run, setup, pledge, first, "releaseDate");
  pledge.raw.loanAmount = fileCell(run, first, "pledge.loanAmount");
  take(pledge, "loanAmount", normalizeNumber(cell(run, first, "pledge.loanAmount"), ctx("loanAmount")));
  take(pledge, "salePrice", normalizeNumber(cell(run, first, "pledge.salePrice"), ctx("salePrice")));
  take(pledge, "remark", normalizeText(cell(run, first, "pledge.remark"), ctx("remark")));
  readRate(run, setup, pledge, first);
  readCompoundingFields(run, pledge, first);
  readStatus(run, pledge, first, hasReleaseDate);
  readDuration(run, setup, pledge, first);
  const photo = httpsOrDrop(run, cell(run, first, "pledge.itemPhoto"), first.rowNumber);
  if (photo !== undefined) pledge.data.itemPhoto = photo;

  // Later rows of the same pledge must not contradict the first. Not while the rows are only provisionally
  // together: whether they are one pledge is the owner's answer, and the "Needs your check" issue says so.
  for (const field of provisional ? [] : (["pledgeDate", "loanAmount"] as const)) {
    const base = comparable(run, setup, first, field);
    const differs = rows.some((row) => {
      const value = comparable(run, setup, row, field);
      return value !== "" && value !== base;
    });
    if (differs) {
      const issue: ImportIssue = { ...ctx(field), kind: "error", message: "The rows of this pledge have different values. Check which rows belong together" };
      pledge.issues.push(issue);
    }
  }
  return pledge;
}

const CUSTOMER_KEYS = FIELD_KEYS.filter((key) => key.startsWith("customer."));

/**
 * Rows that only add an item to a pledge and stage no customer of their own:
 * a row with no name, no date and no amount (it continues the pledge directly
 * above it), and a row whose pledge number was already used by an earlier
 * row and whose customer fields are all blank (it joins that pledge).
 */
export function continuationRows(run: Run, layout: StageLayout): Set<number> {
  const out = new Set<number>();
  if (layout !== "ROW_PER_ITEM") return out;
  const refUsable = pledgeRefUsable(run);
  const seen = new Set<string>();
  run.rows.forEach((row, i) => {
    const blank = (["customer.name", "pledge.pledgeDate", "pledge.loanAmount"] as const).every((key) =>
      isEmptyCell(cell(run, row, key)),
    );
    const ref = refUsable ? cellText(cell(run, row, "pledge.pledgeRef")) : "";
    const noCustomer = CUSTOMER_KEYS.every((key) => isEmptyCell(cell(run, row, key)));
    if ((i > 0 && blank) || (ref !== "" && seen.has(ref) && noCustomer)) out.add(row.rowNumber);
    if (ref !== "") seen.add(ref);
  });
  return out;
}

/** Groups the rows into pledges and builds each one. */
export function stagePledges(
  run: Run,
  layout: Exclude<StageLayout, "CUSTOMERS_ONLY">,
  customerByRow: ReadonlyMap<number, string>,
  continuation: ReadonlySet<number>,
  lines: OpenLines,
): { pledges: PledgeDraft[]; unplaced: UnplacedDraft[] } {
  const setup = pledgeSetup(run);
  type Group = {
    ref: string;
    /** The pledge number as written in the file, or null. */
    fileRef: string | null;
    /** The staged customer of the group's first row that has one. */
    customer: string | undefined;
    rows: TableRow[];
    /** The error to put on the pledge when its number is already taken. */
    duplicate: string | null;
  };
  const groups: Group[] = [];
  const groupOfRow = new Map<number, number>();
  const byKey = new Map<string, number>();
  const byFileRef = new Map<string, number[]>();
  const usedRefs = new Set<string>();
  // Items that belong to no pledge. Never registered under a pledge number or in a group.
  const unplaced: (Omit<UnplacedDraft, "candidates"> & { candidates: readonly number[] })[] = [];
  const unplacedRef = new Map<number, string>();
  const unplacedCandidates = new Map<number, readonly number[]>();
  const leaveUnplaced = (row: TableRow, pledgeRef: string, candidates: readonly number[]): void => {
    const item = buildItem(run, row);
    item.issues.push({
      rowRef: item.rowRef,
      field: "pledgeRef",
      kind: "error",
      message: `Pledge number ${pledgeRef} belongs to two customers. Choose which pledge this item belongs to.`,
    });
    unplaced.push({ item, pledgeRef, candidates });
    unplacedRef.set(row.rowNumber, pledgeRef);
    unplacedCandidates.set(row.rowNumber, candidates);
  };

  const fileRef = (row: TableRow): string | null => {
    // An edited pledge number counts even when the file's column is a 1, 2, 3 counter or missing.
    if (!setup.refUsable && !edited(run, row, "pledge.pledgeRef")) return null;
    const text = cellText(cell(run, row, "pledge.pledgeRef"));
    return text === "" ? null : text;
  };
  const open = (row: TableRow, wanted: string | null, key: string | null, message?: string): void => {
    let ref = wanted ?? `row-${row.rowNumber}`;
    const taken = usedRefs.has(ref);
    if (taken) ref = `${ref} (row ${row.rowNumber})`;
    usedRefs.add(ref);
    const index = groups.length;
    groups.push({
      ref,
      fileRef: wanted,
      customer: customerByRow.get(row.rowNumber),
      rows: [row],
      duplicate: taken ? (message ?? "This pledge number is already used by an earlier row") : null,
    });
    groupOfRow.set(row.rowNumber, index);
    if (key !== null) byKey.set(key, index);
    if (wanted !== null) byFileRef.set(wanted, [...(byFileRef.get(wanted) ?? []), index]);
  };
  const join = (index: number, row: TableRow): void => {
    const group = groups[index];
    if (!group) return;
    group.rows.push(row);
    group.customer ??= customerByRow.get(row.rowNumber);
    groupOfRow.set(row.rowNumber, index);
  };

  // Customers of one name whose "same person?" line is still open: not decided, so a pledge number they share is
  // not an error yet. The pledge carries a "Needs your check" note instead (below).
  const onSameOpenLine = (a: string, b: string): boolean => {
    const line = lines.lineOf.get(a);
    return line !== undefined && line === lines.lineOf.get(b);
  };

  let groupByFields = false;
  if (layout === "ROW_PER_ITEM" && !setup.refUsable) {
    if (run.answers.groupItemRows === undefined) {
      ask(run, {
        id: "GROUP_ITEMS",
        kind: "GROUP_ITEMS",
        field: "pledge.pledgeRef",
        message: "The file has no pledge number. Should rows with the same customer, date and amount be one pledge with several items?",
        options: ["Yes, group them", "No, each row is its own pledge"],
      }, run.rows.length);
    } else groupByFields = run.answers.groupItemRows;
  }

  // The owner chose the pledge for an unplaced item: it joins that pledge if it is still one of the candidates.
  const placed = (row: TableRow, candidates: readonly number[]): boolean => {
    const wanted = run.changes.placements?.get(row.rowNumber);
    const target = wanted === undefined ? undefined : groupOfRow.get(wanted);
    if (target === undefined || !candidates.includes(target)) return false;
    join(target, row);
    return true;
  };

  run.rows.forEach((row, i) => {
    // An excluded row stages nothing. It stays in the table, so the row below it never joins the pledge above it.
    if (run.changes.exclusions?.get(row.rowNumber) === "ROW") return;
    const ref = fileRef(row);
    if (layout === "ROW_PER_PLEDGE") {
      open(row, ref, null);
      return;
    }
    const customer = customerByRow.get(row.rowNumber);
    const prev = run.rows[i - 1];
    const above = prev === undefined ? undefined : groupOfRow.get(prev.rowNumber);

    // A blank row directly under an unplaced item is another item of that same unplaced pledge.
    const aboveRef = prev === undefined ? undefined : unplacedRef.get(prev.rowNumber);
    if (continuation.has(row.rowNumber) && aboveRef !== undefined && (ref === null || ref === aboveRef)) {
      const candidates = prev === undefined ? [] : (unplacedCandidates.get(prev.rowNumber) ?? []);
      if (!placed(row, candidates)) leaveUnplaced(row, aboveRef, candidates);
      return;
    }

    // A continuation row belongs to the pledge of the row directly above it, when the numbers agree.
    if (continuation.has(row.rowNumber) && above !== undefined && (ref === null || groups[above]?.fileRef === ref)) {
      join(above, row);
      return;
    }

    if (ref !== null) {
      const candidates = byFileRef.get(ref) ?? [];
      if (candidates.length === 0) {
        open(row, ref, null);
        return;
      }
      // No customer of its own: the pledge above if it has this number, else the only customer's pledge.
      // When the number belongs to two customers nothing is guessed: the row is an error of its own.
      // Otherwise the pledge of this number that belongs to the same customer.
      if (customer === undefined) {
        const owners = new Set(candidates.map((at) => groups[at]?.customer).filter((owner) => owner !== undefined));
        if (owners.size > 1 && !candidates.includes(above ?? -1)) {
          if (!placed(row, candidates)) leaveUnplaced(row, ref, candidates);
          return;
        }
      }
      const target =
        customer === undefined
          ? (candidates.find((at) => at === above) ?? candidates[0])
          : candidates.find((at) => {
              const owner = groups[at]?.customer;
              return owner === undefined || owner === customer || onSameOpenLine(owner, customer);
            });
      if (target !== undefined) join(target, row);
      else open(row, ref, null, `Pledge number ${ref} is used by two customers`);
      return;
    }

    let key: string | null = null;
    if (groupByFields) {
      const date = comparable(run, setup, row, "pledgeDate");
      const amount = comparable(run, setup, row, "loanAmount");
      if (date !== "" && amount !== "" && customer !== undefined) key = `same:${customer}|${date}|${amount}`;
    }
    const at = key === null ? undefined : byKey.get(key);
    if (at !== undefined) join(at, row);
    else open(row, null, key);
  });

  const pledges = groups.map((group) => {
    const first = group.rows.find((row) => customerByRow.has(row.rowNumber)) ?? (group.rows[0] as TableRow);
    const check = lines.checks.find(
      (c) => c.number === group.fileRef && group.rows.some((row) => c.rows.has(row.rowNumber)),
    );
    const pledge = buildPledge(run, setup, group.rows, group.ref, customerByRow.get(first.rowNumber) ?? "", check !== undefined);
    if (check) {
      const what = check.differs === "region" ? "town" : check.differs;
      pledge.issues.push({
        rowRef: pledge.rowRef,
        field: "pledgeRef",
        kind: "check",
        message: `Same name and same pledge number ${check.number} but a different ${what}. Check whether this is the same person.`,
      });
    }
    if (group.duplicate !== null) {
      pledge.issues.push({ rowRef: pledge.rowRef, field: "pledgeRef", kind: "error", message: group.duplicate });
    }
    return pledge;
  });
  return {
    pledges,
    unplaced: unplaced.map(({ item, pledgeRef, candidates }) => ({
      item,
      pledgeRef,
      candidates: candidates.flatMap((at) => {
        const pledge = pledges[at];
        return pledge ? [{ rowRef: pledge.rowRef, customerRef: pledge.customerRef }] : [];
      }),
    })),
  };
}
