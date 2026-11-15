// lib/import/stage/customers.ts
//
// Customers from the rows (docs/import-feature.md §3 "Customer matching").
// Same name + same region = one customer. Same name with different regions,
// or with different addresses or mobiles, is one line of the "Possible
// duplicate people" table. A name
// that matches an existing customer is always asked (link or create), as a
// line of the same table.
// A row with no usable name gets its own customer carrying an error.

import { nameWithoutMobiles, normalizeMobile, splitNameAndMobile } from "../normalize/mobile";
import { cleanText, isEmptyCell, isIssue, toAsciiDigits } from "../normalize/result";
import { normalizeText } from "../normalize/text";
import type { TableRow } from "../parse";
import { normalizeNameKey } from "../targetSchema";
import type { ImportIssue } from "../types";
import { type Draft, type Run, ask, cell, edited, fileCell, has, hasFor, httpsOrDrop, newDraft, take } from "./run";
import type { StagedCustomer } from "./types";

export const REGION_OPTIONS = [
  "One region for all customers",
  "Take it from each address",
  "Use the full address as the region",
];
export const ADDRESS_OPTIONS = ["Use the customer's region as the address", "One address for all customers"];
export const SAME_PERSON_OPTIONS = ["Same person", "Different people"];
export const EXISTING_OPTIONS = ["Link to the existing customer", "Create a new customer"];
export const LINKED_NOTICE = "Linked to an existing customer; this file's customer details are ignored.";
export const INVALID_MOBILE_OPTIONS = ["Yes, import them without a mobile", "No, I will fix the numbers"];

type CustomerRow = Draft & {
  rowNumber: number;
  name: string | null;
  nameKey: string | null;
  regionKey: string;
  addressKey: string;
  mobile: string | null;
  /** The mobile cell is unusable and the owner has not answered the file-wide question yet. */
  badMobile: boolean;
};

export type CustomerDraft = StagedCustomer & { pending: Set<string> };

const CUSTOMER_FIELDS = [
  "name",
  "region",
  "address",
  "mobile",
  "gender",
  "aadharNo",
  "remark",
  "idProofImg",
  "customerImg",
] as const;

/** Compares regions and addresses: case and spacing do not matter. */
function looseKey(text: string | null): string {
  return (text ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The last part of an address: "12 Main Road, Khargone" -> "Khargone". */
export function lastAddressPart(address: string): string {
  const parts = address
    .split(/[,،]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts[parts.length - 1] ?? address.trim();
}

/*
 * Answer keys. Every customer answer is keyed by a stable anchor: the first
 * sheet row of the group it is about. Positions ("#2") and derived values (a
 * region taken from the address) are never part of a key, so an answer stays
 * with its rows when another answer splits or merges groups: when a group
 * splits, the answer follows the sub-group that holds its anchor row, which is
 * always that sub-group's first row.
 */

/** "Same person?" for one name written with different regions. Anchor: the name's first row. */
export function samePersonRegionSubject(anchorRow: number): string {
  return `region:${anchorRow}`;
}

/** "Same person?" for one name and region with different addresses or mobiles. Anchor: the group's first row. */
export function samePersonAddressSubject(anchorRow: number): string {
  return `address:${anchorRow}`;
}

/** Link-or-create for a name that matches an existing customer: the customer's rowRef. */
export function existingCustomerSubject(anchorRow: number): string {
  return `customer:${anchorRow}`;
}

function readRow(run: Run, row: TableRow): CustomerRow {
  const draft = newDraft();
  const rowRef = `customer:${row.rowNumber}`;
  const ctx = (field: string) => ({ rowRef, field });

  for (const field of CUSTOMER_FIELDS) {
    if (has(run, `customer.${field}`)) draft.raw[field] = fileCell(run, row, `customer.${field}`);
  }

  // Name, and a mobile written next to it when the file has no mobile column.
  let name = take(draft, "name", normalizeText(cell(run, row, "customer.name"), ctx("name")));
  let mobile: string | null = null;
  let badMobile = false;
  if (name !== null && !has(run, "customer.mobile")) {
    const split = splitNameAndMobile(name, ctx("mobile"));
    if (isIssue(split)) {
      if (split.kind === "question" && edited(run, row, "customer.mobile")) {
        // Two numbers next to the name and the owner chose one: the name is what is left without them.
        name = nameWithoutMobiles(name) || name;
        draft.data.name = name;
      } else draft.issues.push(split.kind === "error" ? { ...split, field: "name" } : split);
    } else if (split.value.mobile !== null) {
      name = split.value.name;
      mobile = split.value.mobile;
      draft.data.name = name;
      draft.data.mobile = mobile;
    }
  }
  if (hasFor(run, row, "customer.mobile")) {
    // An edited mobile replaces one that was written next to the name.
    if (edited(run, row, "customer.mobile")) {
      mobile = null;
      delete draft.data.mobile;
    }
    const result = normalizeMobile(cell(run, row, "customer.mobile"), ctx("mobile"));
    if (isIssue(result) && result.kind === "error") {
      // Mobile is optional: numbers that cannot be used are one question for the whole file.
      const answer = run.answers.invalidMobiles;
      if (answer === undefined) {
        badMobile = true;
        // Asked here to keep the question's place in the list; its row count is
        // corrected once links are known (customers linked to an existing one do not count).
        ask(run, {
          id: "INVALID_MOBILES",
          kind: "INVALID_MOBILES",
          field: "customer.mobile",
          message: "",
          options: INVALID_MOBILE_OPTIONS,
        });
      } else if (!answer) draft.issues.push(result);
      // Answered yes: the customer is staged without a mobile; `raw` keeps what the file said.
    } else {
      mobile = take(draft, "mobile", result);
    }
  }

  // Row-aware: an edited row uses its edit, every other row the file-wide answer.
  const hasAddress = hasFor(run, row, "customer.address");
  const hasRegion = hasFor(run, row, "customer.region");
  let address = hasAddress
    ? take(draft, "address", normalizeText(cell(run, row, "customer.address"), ctx("address")))
    : null;
  let region = hasRegion
    ? take(draft, "region", normalizeText(cell(run, row, "customer.region"), ctx("region")))
    : null;

  if (!hasRegion) {
    const answer = run.answers.region;
    if (answer?.mode === "ONE") region = cleanText(answer.value) || null;
    else if (answer && hasAddress) {
      region = address === null ? null : answer.mode === "FROM_ADDRESS" ? lastAddressPart(address) : address;
      // No address to take it from: the address problem is reported, not a second one for region.
      if (address === null) draft.pending.add("region");
    } else {
      draft.pending.add("region");
      ask(run, {
        id: "REGION",
        kind: "REGION",
        field: "customer.region",
        message: "The file has no region (village or town) column. Where should each customer's region come from?",
        options: has(run, "customer.address") ? REGION_OPTIONS : REGION_OPTIONS.slice(0, 1),
      });
    }
    if (region !== null) draft.data.region = region;
  }

  if (!hasAddress) {
    const answer = run.answers.address;
    if (answer?.mode === "ONE") address = cleanText(answer.value) || null;
    else if (answer?.mode === "USE_REGION") {
      address = region;
      if (draft.pending.has("region")) draft.pending.add("address");
    } else {
      draft.pending.add("address");
      ask(run, {
        id: "ADDRESS",
        kind: "ADDRESS",
        field: "customer.address",
        message: "The file has no address column. What should be used as each customer's address?",
        options: ADDRESS_OPTIONS,
      });
    }
    if (address !== null) draft.data.address = address;
  }

  const gender = cell(run, row, "customer.gender");
  if (!isEmptyCell(gender)) draft.data.gender = cleanText(String(gender));
  const aadhaar = cell(run, row, "customer.aadharNo");
  if (!isEmptyCell(aadhaar)) draft.data.aadharNo = toAsciiDigits(String(aadhaar)).replace(/[\s-]/g, "");
  take(draft, "remark", normalizeText(cell(run, row, "customer.remark"), ctx("remark")));
  for (const field of ["idProofImg", "customerImg"] as const) {
    const link = httpsOrDrop(run, cell(run, row, `customer.${field}`), row.rowNumber);
    if (link !== undefined) draft.data[field] = link;
  }

  return {
    ...draft,
    rowNumber: row.rowNumber,
    name,
    nameKey: name === null ? null : normalizeNameKey(name),
    // Only a region written in the file tells people apart. A region that is
    // pending, one value for all, or taken from the address says nothing the
    // address does not, so it never splits a name: different addresses are
    // the "same person?" line, whatever the region answer is.
    regionKey: has(run, "customer.region") ? looseKey(region) : "",
    addressKey: looseKey(address),
    mobile,
    badMobile,
  };
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values.filter((v) => v !== ""))];
}

type Dimension = (row: CustomerRow) => string;

const firstRow = (rows: readonly CustomerRow[]): number => Math.min(...rows.map((row) => row.rowNumber));

/**
 * The owner said "different people": splits the rows by the values that
 * differ. A row that is blank in a differing value says nothing about which
 * person it is, so it never forms its own customer: it joins the earliest
 * sub-group that agrees with it on the values it does have, and a sub-group
 * fills in the values it did not know as rows join, so no row can join a
 * sub-group that holds a different value. Each sub-group is
 * returned in sheet order, so its first row is its anchor.
 */
function splitDifferent(rows: readonly CustomerRow[], dimensions: readonly Dimension[]): CustomerRow[][] {
  type Sub = { values: string[]; rows: CustomerRow[] };
  const subs: Sub[] = [];
  const valuesOf = (row: CustomerRow) => dimensions.map((dimension) => dimension(row));
  const complete = rows.filter((row) => valuesOf(row).every((value) => value !== ""));
  const partial = rows.filter((row) => valuesOf(row).some((value) => value === ""));

  for (const row of complete) {
    const values = valuesOf(row);
    const sub = subs.find((s) => s.values.every((value, i) => value === values[i]));
    if (sub) sub.rows.push(row);
    else subs.push({ values, rows: [row] });
  }
  for (const row of partial) {
    const values = valuesOf(row);
    const fits = (s: Sub) => values.every((value, i) => value === "" || s.values[i] === "" || s.values[i] === value);
    const earliest = subs.filter(fits).sort((x, y) => firstRow(x.rows) - firstRow(y.rows))[0];
    if (earliest) {
      earliest.rows.push(row);
      // What the group did not know yet is filled in, so a later row cannot join with a different value.
      earliest.values = earliest.values.map((value, i) => (value === "" ? (values[i] ?? "") : value));
    } else subs.push({ values, rows: [row] });
  }
  return subs
    .map((sub) => [...sub.rows].sort((x, y) => x.rowNumber - y.rowNumber))
    .sort((x, y) => firstRow(x) - firstRow(y));
}

/** One staged customer from the rows that are the same person: per field, the first row that says anything. */
function merge(rows: readonly CustomerRow[], customerRef: string): CustomerDraft {
  const first = rows[0];
  const rowRef = `customer:${first?.rowNumber ?? 0}`;
  const data: Record<string, unknown> = { customerRef };
  const issues: ImportIssue[] = [];
  const pending = new Set<string>();
  for (const field of CUSTOMER_FIELDS) {
    const source = rows.find((row) => row.data[field] !== undefined || row.issues.some((i) => i.field === field));
    if (source) {
      if (source.data[field] !== undefined) data[field] = source.data[field];
      for (const issue of source.issues) if (issue.field === field) issues.push({ ...issue, rowRef });
    }
    if (rows.every((row) => row.pending.has(field))) pending.add(field);
  }
  return {
    rowRef,
    customerRef,
    rowNumbers: rows.map((row) => row.rowNumber),
    data,
    raw: first?.raw ?? {},
    link: null,
    issues,
    pending,
  };
}

/**
 * Splits the rows of one name into the people they are. A name still to be
 * decided becomes one line of the "Possible duplicate people" table.
 */
/** Same name and same pledge number, but the rows differ in the town, address or mobile. */
export type PersonCheck = { number: string; differs: "region" | "address" | "mobile"; rows: ReadonlySet<number> };

/** What is still undecided about people, for the pledge step. Never an answer. */
export type OpenLines = {
  /** customerRef -> subject of the open region line the customer is on. */
  lineOf: ReadonlyMap<string, string>;
  checks: PersonCheck[];
};

type NameInfo = { regionLine: string | null; checks: PersonCheck[] };

/** Pledge numbers carried by rows of two or more of the groups (the groups are told apart by town). */
function sharedAcross(groups: readonly CustomerRow[][], numberOf: ReadonlyMap<number, string>): PersonCheck[] {
  const where = new Map<string, { groups: Set<number>; rows: Set<number> }>();
  groups.forEach((group, i) => {
    for (const row of group) {
      const number = numberOf.get(row.rowNumber);
      if (number === undefined) continue;
      const entry = where.get(number) ?? { groups: new Set<number>(), rows: new Set<number>() };
      entry.groups.add(i);
      entry.rows.add(row.rowNumber);
      where.set(number, entry);
    }
  });
  return [...where].filter(([, e]) => e.groups.size > 1).map(([number, e]) => ({ number, differs: "region", rows: e.rows }));
}

/** Pledge numbers carried by rows that hold two different non-blank values of the differing field. */
function conflicting(
  rows: readonly CustomerRow[],
  numberOf: ReadonlyMap<number, string>,
  differs: "address" | "mobile",
): PersonCheck[] {
  const where = new Map<string, { values: Set<string>; rows: Set<number> }>();
  for (const row of rows) {
    const number = numberOf.get(row.rowNumber);
    if (number === undefined) continue;
    const entry = where.get(number) ?? { values: new Set<string>(), rows: new Set<number>() };
    const value = differs === "address" ? row.addressKey : (row.mobile ?? "");
    if (value !== "") entry.values.add(value);
    entry.rows.add(row.rowNumber);
    where.set(number, entry);
  }
  return [...where].filter(([, e]) => e.values.size > 1).map(([number, e]) => ({ number, differs, rows: e.rows }));
}

function splitName(run: Run, rows: CustomerRow[], numberOf: ReadonlyMap<number, string>, info: NameInfo): CustomerRow[][] {
  const name = rows[0]?.name ?? "";
  const byRegion = groupBy(rows, (row) => row.regionKey);

  if (byRegion.size > 1) {
    const subject = samePersonRegionSubject(rows[0]?.rowNumber ?? 0);
    const answer = run.answers.samePerson?.[subject];
    if (answer === true) return [rows];
    if (answer === undefined) {
      // Kept apart until the owner decides. A shared pledge number is not an answer: it only marks the rows.
      run.duplicates.set(subject, {
        subject,
        name,
        differs: "region",
        values: [...byRegion.values()].map((group) => String(group[0]?.data.region ?? "")),
        rowCount: rows.length,
      });
      info.regionLine = subject;
      info.checks.push(...sharedAcross([...byRegion.values()], numberOf));
      return [...byRegion.values()];
    }
  }
  // Different people (or one region): a row with no region joins the earliest region.
  const regionGroups = byRegion.size > 1 ? splitDifferent(rows, [(row) => row.regionKey]) : [...byRegion.values()];

  const out: CustomerRow[][] = [];
  for (const group of regionGroups) {
    const addresses = distinct(group.map((row) => row.addressKey));
    const mobiles = distinct(group.map((row) => row.mobile ?? ""));
    if (addresses.length <= 1 && mobiles.length <= 1) {
      out.push(group);
      continue;
    }
    const subject = samePersonAddressSubject(group[0]?.rowNumber ?? 0);
    const answer = run.answers.samePerson?.[subject];
    if (answer === false) {
      const dimensions: Dimension[] = [];
      if (addresses.length > 1) dimensions.push((row) => row.addressKey);
      if (mobiles.length > 1) dimensions.push((row) => row.mobile ?? "");
      out.push(...splitDifferent(group, dimensions));
      continue;
    }
    if (answer === undefined) {
      // Same name + same region = one customer (the settled rule) until the owner says otherwise.
      const byAddress = addresses.length > 1;
      const seen = new Set<string>();
      const values: string[] = [];
      for (const row of group) {
        const key = byAddress ? row.addressKey : (row.mobile ?? "");
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        values.push(String((byAddress ? row.data.address : row.mobile) ?? ""));
      }
      run.duplicates.set(subject, { subject, name, differs: byAddress ? "address" : "mobile", values, rowCount: group.length });
      info.checks.push(...conflicting(group, numberOf, byAddress ? "address" : "mobile"));
    }
    out.push(group);
  }
  return out;
}

/**
 * Stages the customers of the given rows. `customerByRow` says which staged
 * customer each row belongs to.
 */
export function stageCustomers(
  run: Run,
  rows: readonly TableRow[],
  numberOf: ReadonlyMap<number, string> = new Map(),
): { customers: CustomerDraft[]; customerByRow: Map<number, string>; openLines: OpenLines } {
  const read = rows.map((row) => readRow(run, row));
  const customers: CustomerDraft[] = [];
  const used = new Map<string, number>();
  const lineOf = new Map<string, string>();
  const checks: PersonCheck[] = [];

  const add = (group: readonly CustomerRow[], baseRef: string) => {
    const count = (used.get(baseRef) ?? 0) + 1;
    used.set(baseRef, count);
    const customer = merge(group, count === 1 ? baseRef : `${baseRef} #${count}`);
    customers.push(customer);
    return customer;
  };

  const named = groupBy(
    read.filter((row) => row.nameKey !== null),
    (row) => row.nameKey ?? "",
  );
  for (const [nameKey, group] of named) {
    const existing = run.context.existingCustomers.filter((c) => c.nameKey === nameKey);
    const info: NameInfo = { regionLine: null, checks: [] };
    const people = splitName(run, group, numberOf, info);
    checks.push(...info.checks);
    for (const person of people) {
      const customer = add(person, nameKey);
      if (info.regionLine !== null) lineOf.set(customer.customerRef, info.regionLine);
      if (existing.length === 0) continue;
      const subject = existingCustomerSubject(person[0]?.rowNumber ?? 0);
      const answer = run.answers.existingCustomers?.[subject];
      if (answer?.action === "LINK" && existing.some((c) => c.id === answer.customerId)) {
        customer.link = { customerId: answer.customerId };
        // The existing record is not changed, so problems with this file's details do not block.
        customer.issues = [];
        customer.notice = LINKED_NOTICE;
      } else if (answer?.action !== "CREATE") {
        // Always asked, never guessed: one line of the "Possible duplicate people" table.
        run.duplicates.set(`existing:${subject}`, {
          subject,
          name: String(customer.data.name ?? ""),
          differs: "existing",
          values: existing.map((c) => c.region),
          existing: existing.map((c) => ({ customerId: c.id, region: c.region })),
          rowCount: customer.rowNumbers.length,
        });
      }
    }
  }
  for (const row of read) {
    if (row.nameKey === null) add([row], `row-${row.rowNumber}`);
  }

  // Unusable mobiles of customers linked to an existing one are never written, so they are not asked about.
  const mobiles = run.questions.get("INVALID_MOBILES");
  if (mobiles) {
    const bad = new Set(read.filter((row) => row.badMobile).map((row) => row.rowNumber));
    const counted = customers.reduce(
      (sum, customer) => (customer.link === null ? sum + customer.rowNumbers.filter((n) => bad.has(n)).length : sum),
      0,
    );
    if (counted === 0) run.questions.delete("INVALID_MOBILES");
    else mobiles.rowCount = counted;
  }

  customers.sort((a, b) => (a.rowNumbers[0] ?? 0) - (b.rowNumbers[0] ?? 0));
  const customerByRow = new Map<number, string>();
  for (const customer of customers) {
    for (const n of customer.rowNumbers) customerByRow.set(n, customer.customerRef);
  }
  return { customers, customerByRow, openLines: { lineOf, checks } };
}
