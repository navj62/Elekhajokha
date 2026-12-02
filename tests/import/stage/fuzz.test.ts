// Fuzz test for the staging engine: random files, random answers and random
// row changes, from fixed seeds so every run is the same. Whatever the input,
// no sheet row may be lost or staged twice:
//  - every row that is not excluded is in exactly one pledge or is exactly one
//    unplaced item (layouts with pledges), and every such row that is not an
//    excluded item gives exactly one item;
//  - no row is in two customers, no excluded row is in any, every kept row of a
//    customers-only file is in exactly one, and every pledge's customer exists;
//  - references are unique, counts match the lists, and a second run of the
//    same input gives the same result.
// Pure: no database. No new dependency (a small seeded generator). About 2 s
// on its own; its time limit leaves room for a full parallel `npm test`.

import { describe, expect, it } from "vitest";
import type { FieldKey, Layout } from "../../../lib/import/ai/fields";
import type { CellValue } from "../../../lib/import/parse";
import {
  type FileAnswers,
  type RowChanges,
  type RowExclusion,
  type StageResult,
  getImportBlockers,
  stageImport,
} from "../../../lib/import/stage";
import { CATALOGUE, FULL_HEADERS, FULL_MAPPING, NOW, mapping, table } from "./helpers";

/** mulberry32: a small, fast, seeded generator. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number): number => Math.floor(next() * max);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T;
  const chance = (p: number): boolean => next() < p;
  return { int, pick, chance };
}

type Gen = ReturnType<typeof generator>;

const NAMES = ["Ramesh Barde", "ramesh  barde", "Sita Devi", "सीता देवी", "Mohan Lal", "?????", "", "Kamla Bai", "Ramesh Barde 9876543210"];
const TOWNS = ["Khargone", "Sanawad", "", "Indore", "खरगोन"];
const ADDRESSES = ["Bus Stand", "Main Road", "", "Ward 4, Khargone"];
const REFS = ["A-1", "A-2", "A-3", "A-4", "A-5", "", "1", "B 7"];
const DATES = ["2026-04-03", "2025-12-31", "03/04/2026", "31/12/2025", "", "not a date", "2026-02-30"];
const AMOUNTS = ["5000", "12,500", "₹ 7000", "", "abc", "-5", "1,00,000"];
const RATES = ["24", "2", "1.5", "", "0", "x"];
const COMPOUNDING = ["Yearly", "Monthly", "", "Half-yearly", "weird"];
const ITEMS = [
  "Ring",
  "Chain",
  "चांदी चैन १",
  "Payel",
  "Tops jodi",
  "Kamarbandh",
  "Ring, Chain",
  "",
  "Sone ki chain 2 tola",
  "लेडीज अंगूठी",
  "Hasli",
  "nath set",
  "Nath  Set",
  "Gold Bangles",
  "(N) Payal",
];
const METALS = ["Gold", "Silver", "", "सोना", "xyz"];
const WEIGHTS = ["4", "10.5", "", "00", "2 tola", "5000", "3 gm", "abc"];
const PURITIES = ["22K", "916", "91.6", "", "80", "999", "x"];

function cellFor(gen: Gen, header: string): CellValue {
  switch (header) {
    case "No":
      return gen.pick(REFS);
    case "Name":
      return gen.pick(NAMES);
    case "Town":
      return gen.pick(TOWNS);
    case "Address":
      return gen.pick(ADDRESSES);
    case "Date":
      return gen.pick(DATES);
    case "Amount":
      return gen.pick(AMOUNTS);
    case "Rate":
      return gen.pick(RATES);
    case "Compounding":
      return gen.pick(COMPOUNDING);
    case "Item":
      return gen.pick(ITEMS);
    case "Metal":
      return gen.pick(METALS);
    case "Gross":
    case "Net":
      return gen.pick(WEIGHTS);
    case "Purity":
      return gen.pick(PURITIES);
    default:
      return null;
  }
}

/** Optional columns a random mapping may leave out. */
const DROPPABLE: FieldKey[] = [
  "pledge.pledgeRef",
  "customer.region",
  "customer.address",
  "pledge.interestRate",
  "pledge.compoundingDuration",
  "item.metalType",
  "item.netWeight",
  "item.purity",
];

const LAYOUTS: Layout[] = ["ROW_PER_PLEDGE", "ROW_PER_ITEM", "CUSTOMERS_ONLY", "UNSURE"];

function randomAnswers(gen: Gen): FileAnswers {
  const answers: FileAnswers = {};
  if (gen.chance(0.5)) answers.layout = gen.pick(["ROW_PER_PLEDGE", "ROW_PER_ITEM", "CUSTOMERS_ONLY"] as const);
  if (gen.chance(0.5)) answers.region = gen.pick([{ mode: "ONE", value: "Khargone" }, { mode: "FROM_ADDRESS" }, { mode: "FULL_ADDRESS" }] as const);
  if (gen.chance(0.5)) answers.address = gen.pick([{ mode: "USE_REGION" }, { mode: "ONE", value: "Main Road" }] as const);
  if (gen.chance(0.5)) answers.rateUnit = gen.pick(["MONTHLY", "YEARLY"] as const);
  if (gen.chance(0.5)) answers.interestRate = "24";
  if (gen.chance(0.5)) answers.compounding = { allowCompounding: gen.chance(0.5), compoundingDuration: "YEARLY" };
  if (gen.chance(0.5)) answers.dateOrder = { pledgeDate: gen.pick(["DMY", "MDY"] as const) };
  if (gen.chance(0.5)) answers.singleWeight = gen.chance(0.5);
  if (gen.chance(0.3)) answers.tola = gen.pick([{ mode: "CONVERT", gramsPerTola: "11.664" }, { mode: "MANUAL" }] as const);
  if (gen.chance(0.3)) answers.weightUnits = { gm: "g" };
  if (gen.chance(0.5)) answers.invalidMobiles = gen.chance(0.5);
  if (gen.chance(0.5)) {
    answers.purity = gen.chance(0.5)
      ? { mode: "DEFAULT", gold: "91.6", silver: "80" }
      : { mode: "TABLE", rows: [{ itemType: "Chain", metal: "SILVER", purity: "80" }, { itemType: "Ring", metal: "GOLD", purity: "91.6" }] };
  }
  if (gen.chance(0.6)) {
    answers.itemTypes = {
      kamarbandh: gen.pick([{ action: "CREATE", label: "Kamarbandh" }, { action: "MAP", label: "Other" }] as const),
      tops: gen.pick([{ action: "MAP", label: "Earrings" }, { action: "CREATE", label: "Jhumka" }] as const),
      hasli: { action: "CREATE", label: gen.pick(["Hasli", "jhumka", "Necklace"]) },
      "ki chain tola": { action: "MAP", label: gen.pick(["Chain", "Deleted Type"]) },
    };
  }
  if (gen.chance(0.5)) answers.metalByType = { kamarbandh: "SILVER", hasli: "GOLD", tops: "GOLD", "nath set": "GOLD" };
  if (gen.chance(0.4)) answers.groupItemRows = gen.chance(0.5);
  if (gen.chance(0.3)) answers.statusValues = {};
  if (gen.chance(0.5)) answers.samePerson = { "region:2": gen.chance(0.5), "address:2": gen.chance(0.5), "region:3": gen.chance(0.5) };
  if (gen.chance(0.3)) answers.existingCustomers = { "customer:2": { action: "CREATE" } };
  return answers;
}

function randomChanges(gen: Gen, rowNumbers: readonly number[]): RowChanges {
  const exclusions = new Map<number, RowExclusion>();
  const overrides = new Map<number, Partial<Record<FieldKey, CellValue>>>();
  const placements = new Map<number, number>();
  for (const rowNumber of rowNumbers) {
    if (gen.chance(0.08)) exclusions.set(rowNumber, gen.chance(0.7) ? "ROW" : "ITEM");
    if (gen.chance(0.08)) overrides.set(rowNumber, { "item.itemType": gen.pick(["Chain", "Ring", "Payal", ""]) });
    if (gen.chance(0.05)) overrides.set(rowNumber, { ...overrides.get(rowNumber), "customer.name": gen.pick(["Ramesh Barde", "New Name"]) });
    if (gen.chance(0.05)) placements.set(rowNumber, gen.pick(rowNumbers));
  }
  return { exclusions, overrides, placements };
}

type Case = { result: StageResult; again: StageResult; rowNumbers: number[]; changes: RowChanges; layout: Layout };

function runCase(seed: number): Case {
  const gen = generator(seed);
  const rows = Array.from({ length: 1 + gen.int(40) }, () => FULL_HEADERS.map((header) => cellFor(gen, header)));
  const t = table(FULL_HEADERS, rows);
  const columns: Partial<Record<FieldKey, string | null>> = { ...FULL_MAPPING };
  for (const key of DROPPABLE) if (gen.chance(0.25)) columns[key] = null;
  const layout = gen.pick(LAYOUTS);
  const m = mapping(layout, columns);
  const answers = randomAnswers(gen);
  const rowNumbers = t.rows.map((row) => row.rowNumber);
  const changes = randomChanges(gen, rowNumbers);
  const input = { table: t, merges: [], mapping: m, answers, context: { itemTypes: CATALOGUE, existingCustomers: [] }, rowChanges: changes, now: NOW };
  return { result: stageImport(input), again: stageImport(input), rowNumbers, changes, layout };
}

/** How often each row number occurs in a list of lists. */
function tally(lists: readonly (readonly number[])[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const list of lists) for (const n of list) counts.set(n, (counts.get(n) ?? 0) + 1);
  return counts;
}

function checkCase(seed: number): Case {
  const found = runCase(seed);
  const { result, again, rowNumbers, changes } = found;
  const where = `seed ${seed}`;
  const excluded = (n: number) => changes.exclusions?.get(n);
  const kept = rowNumbers.filter((n) => excluded(n) !== "ROW");

  // Same input, same result.
  expect(JSON.stringify(again), where).toBe(JSON.stringify(result));

  // No row is in two customers, and no customer row is excluded.
  const customerRows = tally(result.customers.map((c) => c.rowNumbers));
  for (const [n, count] of customerRows) {
    expect(count, `${where}: row ${n} in ${count} customers`).toBe(1);
    expect(excluded(n), `${where}: excluded row ${n} in a customer`).not.toBe("ROW");
  }

  const pledgeLayout = result.pledges.length > 0 || result.unplacedItems.length > 0;
  if (!pledgeLayout) {
    // Customers only (or no pledges at all): every kept row is in exactly one customer.
    if (result.layout === "CUSTOMERS_ONLY" || result.layout === "UNSURE") {
      for (const n of kept) expect(customerRows.get(n), `${where}: row ${n} lost (customers only)`).toBe(1);
    }
  } else {
    // Every kept row is in exactly one pledge or is exactly one unplaced item.
    const placedRows = tally([...result.pledges.map((p) => p.rowNumbers), result.unplacedItems.map((u) => u.rowNumber)]);
    for (const n of kept) expect(placedRows.get(n), `${where}: row ${n} in ${placedRows.get(n) ?? 0} pledges/unplaced`).toBe(1);
    for (const n of placedRows.keys()) expect(excluded(n), `${where}: excluded row ${n} staged`).not.toBe("ROW");

    // Every kept row that is not an excluded item gives exactly one item.
    const itemRows = tally([...result.pledges.map((p) => p.items.map((i) => i.rowNumber)), result.unplacedItems.map((u) => u.rowNumber)]);
    for (const n of kept) {
      const want = excluded(n) === "ITEM" ? 0 : 1;
      expect(itemRows.get(n) ?? 0, `${where}: row ${n} gives ${itemRows.get(n) ?? 0} items`).toBe(want);
    }

    // Every pledge that names a customer names one that was staged.
    const pledgeCustomers = new Set(result.customers.map((c) => c.customerRef));
    for (const pledge of result.pledges) {
      if (pledge.customerRef !== "") expect(pledgeCustomers.has(pledge.customerRef), `${where}: pledge ${pledge.rowRef} has no customer`).toBe(true);
    }
  }

  // References are unique.
  const refs = [
    ...result.customers.map((c) => c.rowRef),
    ...result.pledges.map((p) => p.rowRef),
    ...result.pledges.flatMap((p) => p.items.map((i) => i.rowRef)),
    ...result.unplacedItems.map((u) => u.rowRef),
  ];
  const itemRefs = refs.filter((ref) => ref.startsWith("item:"));
  expect(new Set(itemRefs).size, `${where}: duplicate item refs`).toBe(itemRefs.length);
  expect(new Set(result.customers.map((c) => c.rowRef)).size, `${where}: duplicate customer refs`).toBe(result.customers.length);
  expect(new Set(result.pledges.map((p) => p.rowRef)).size, `${where}: duplicate pledge refs`).toBe(result.pledges.length);

  // Counts match the lists, and the blockers can always be computed.
  expect(result.counts.customers, where).toBe(result.customers.length);
  expect(result.counts.pledges, where).toBe(result.pledges.length);
  expect(result.counts.items, where).toBe(result.pledges.reduce((sum, p) => sum + p.items.length, 0));
  expect(result.counts.unplacedItems, where).toBe(result.unplacedItems.length);
  const blockers = getImportBlockers(result);
  expect(blockers.blocked, where).toBe(blockers.errors + blockers.checks + blockers.openSteps + blockers.unplacedItems > 0);
  return found;
}

const SEEDS = Array.from({ length: 400 }, (_, i) => 1000 + i);

describe("staging fuzz: random files lose and duplicate no rows", () => {
  it(`holds for ${SEEDS.length} random files across every layout`, () => {
    const layouts = new Set<string>();
    const seen = { withPledges: 0, multiItemPledges: 0, unplaced: 0, rowExcluded: 0, itemExcluded: 0, itemSetup: 0, customersOnly: 0 };
    for (const seed of SEEDS) {
      const { result, changes, layout } = checkCase(seed);
      layouts.add(layout);
      if (result.pledges.length > 0) seen.withPledges += 1;
      if (result.pledges.some((p) => p.items.length > 1)) seen.multiItemPledges += 1;
      if (result.unplacedItems.length > 0) seen.unplaced += 1;
      if ([...(changes.exclusions?.values() ?? [])].includes("ROW")) seen.rowExcluded += 1;
      if ([...(changes.exclusions?.values() ?? [])].includes("ITEM")) seen.itemExcluded += 1;
      if (result.openQuestions.some((q) => q.kind === "ITEM_SETUP")) seen.itemSetup += 1;
      if (result.layout === "CUSTOMERS_ONLY") seen.customersOnly += 1;
    }
    // The seeds cover every layout the mapping can name, and every situation the checks are about.
    expect([...layouts].sort()).toEqual([...LAYOUTS].sort());
    // Measured on the seeds above: 251 / 67 / 5 / 241 / 148 / 241 / 101. The floors keep the fuzz from passing vacuously.
    expect(seen.withPledges).toBeGreaterThanOrEqual(150);
    expect(seen.multiItemPledges).toBeGreaterThanOrEqual(30);
    expect(seen.unplaced).toBeGreaterThanOrEqual(3);
    expect(seen.rowExcluded).toBeGreaterThanOrEqual(150);
    expect(seen.itemExcluded).toBeGreaterThanOrEqual(80);
    expect(seen.itemSetup).toBeGreaterThanOrEqual(100);
    expect(seen.customersOnly).toBeGreaterThanOrEqual(50);
  }, 60_000);
});
