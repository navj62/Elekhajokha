// The four sample files through staging. The numbers are owned by the product
// owner (docs/import-samples.md): confirmed 2026-11-14. Mapping = the owner's
// answer keys in samples/expected. Run also with TZ=Asia/Kolkata.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIELD_KEYS } from "../../../lib/import/ai/fields";
import type { ColumnMapping, FieldMapping } from "../../../lib/import/ai/mappingSchema";
import { type Table, extractTable, findHeaderRow, readSheet } from "../../../lib/import/parse";
import { type FileAnswers, type StageResult, stageImport } from "../../../lib/import/stage";
import { CATALOGUE, NOW } from "./helpers";

const SAMPLES = path.resolve(__dirname, "../../../samples");

type Loaded = { table: Table; merges: Awaited<ReturnType<typeof readSheet>>["merges"]; mapping: ColumnMapping };

async function load(fileName: string): Promise<Loaded> {
  const sheet = await readSheet(readFileSync(path.join(SAMPLES, fileName)), fileName);
  const header = findHeaderRow(sheet.rows);
  if (header === null) throw new Error(`no header row in ${fileName}`);
  const key = JSON.parse(readFileSync(path.join(SAMPLES, "expected", fileName.replace(/\.\w+$/, ".json")), "utf8")) as {
    layout: ColumnMapping["layout"];
    fields: Record<string, string | null>;
  };
  const fields = {} as Record<(typeof FIELD_KEYS)[number], FieldMapping>;
  for (const k of FIELD_KEYS) fields[k] = { column: key.fields[k] ?? null, confidence: 1 };
  return { table: extractTable(sheet.rows, header), merges: sheet.merges, mapping: { layout: key.layout, fields, questions: [] } };
}

const run = (f: Loaded, answers: FileAnswers = {}, existingCustomers: { id: string; nameKey: string; region: string }[] = []): StageResult =>
  stageImport({ ...f, answers, context: { itemTypes: CATALOGUE, existingCustomers }, now: NOW });

const GOLD_WORDS = /ring|tops|टॉप्स|एरिंग|अंगूठी|मंगलसूत्र|mani|hasli|हंसली/i;

/** Answers every open step the way the owner could: the fixed fixture used for the confirmed numbers. */
function fixtureAnswers(f: Loaded): FileAnswers {
  const answers: FileAnswers = {
    region: { mode: "ONE", value: "Nepanagar" },
    address: { mode: "USE_REGION" },
    rateUnit: "MONTHLY",
    compounding: { allowCompounding: false, compoundingDuration: "YEARLY" },
    singleWeight: true,
    purity: { mode: "DEFAULT", gold: "91.6", silver: "80" },
    duration: "PERIODS",
    invalidMobiles: true,
    metalByType: {},
    itemTypes: {},
    samePerson: {},
  };
  const open = run(f);
  // The Item types step's lines that need something, answered as the owner could: the suggestion, else a new type
  // named after the cleaned text (the name the step pre-fills).
  for (const line of open.itemTypeLines) {
    if (line.needsMetal) (answers.metalByType ??= {})[line.key] = GOLD_WORDS.test(line.key + line.cleaned) ? "GOLD" : "SILVER";
    if (line.needsType) {
      (answers.itemTypes ??= {})[line.key] = line.suggestedType
        ? { action: "MAP", label: line.suggestedType }
        : { action: "CREATE", label: line.cleaned };
    }
  }
  for (const question of open.openQuestions) {
    for (const row of question.peopleRows ?? []) (answers.samePerson ??= {})[row.subject] = true;
  }
  return answers;
}

const shape = (r: StageResult) => ({
  customers: r.counts.customers,
  pledges: r.counts.pledges,
  items: r.counts.items,
  steps: r.counts.steps,
  decisions: r.counts.decisions,
  errors: r.counts.errors,
});

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

describe("1_php_ledger_export.csv", () => {
  let f: Loaded;
  beforeAll(async () => {
    f = await load("1_php_ledger_export.csv");
  });

  it("before any answer: 41 customers, 60 pledges, 60 items; 7 steps, 31 decisions", () => {
    const r = run(f);
    expect(shape(r)).toEqual({ customers: 41, pledges: 60, items: 60, steps: 7, decisions: 31, errors: 18 });
    expect(r.openQuestions.map((q) => [q.id, q.decisions])).toEqual([
      ["REGION", 1],
      ["SINGLE_WEIGHT", 1],
      ["PURITY", 1],
      ["RATE_UNIT", 1],
      ["COMPOUNDING", 1],
      ["ITEM_SETUP", 14],
      ["DUPLICATE_PEOPLE", 12],
    ]);
    expect(r.counts).toMatchObject({ itemTypeDecisions: 8, rowQuestions: 0, notices: 1 });
    const setup = r.itemTypeLines.filter((line) => line.needsType || line.needsMetal);
    expect(setup).toHaveLength(10);
    expect(setup.filter((line) => line.needsType)).toHaveLength(8);
    expect(setup.filter((line) => line.needsMetal)).toHaveLength(6);
    expect(setup.find((line) => line.suggestedType === "Ring")?.cleaned).toBe("लेडीज अंगूठी");
  });

  it("the errors are the ones in the file", () => {
    const issues = (r: StageResult) => [
      ...r.customers.flatMap((c) => c.issues),
      ...r.pledges.flatMap((p) => [...p.issues, ...p.items.flatMap((i) => i.issues)]),
    ];
    const byField = new Map<string, number>();
    for (const issue of issues(run(f))) byField.set(`${issue.field}`, (byField.get(`${issue.field}`) ?? 0) + 1);
    expect(Object.fromEntries(byField)).toEqual({ address: 2, grossWeight: 9, interestRate: 4, name: 3 });
  });

  it("37 photo file names are dropped with one notice; status: 39 RELEASED, 21 ACTIVE", () => {
    const r = run(f);
    expect(r.notices.map((n) => [n.kind, n.rowNumbers.length])).toEqual([["PHOTO_DROPPED", 37]]);
    const status = new Map<unknown, number>();
    for (const p of r.pledges) status.set(p.data.status, (status.get(p.data.status) ?? 0) + 1);
    expect(Object.fromEntries(status)).toEqual({ RELEASED: 39, ACTIVE: 21 });
  });

  it("with the fixture answers nothing is left to ask", () => {
    const r = run(f, fixtureAnswers(f));
    expect(shape(r)).toEqual({ customers: 41, pledges: 60, items: 60, steps: 0, decisions: 0, errors: 18 });
    // Tops is pre-selected as Earrings (owner rule), so it is mapped, not created: 6 new types, not 7.
    expect(r.newItemTypes).toHaveLength(6);
    expect(r.newItemTypes.map((label) => label.toLowerCase())).not.toContain("tops");
  });

  it("5 existing customers with matching names add 5 'link or new' lines to the same table", () => {
    const names = run(f).customers.filter((c) => c.data.name).map((c) => c.customerRef);
    const existing = [0, 5, 10, 15, 20].map((i, n) => ({ id: `fake-${n + 1}`, nameKey: names[i] ?? "", region: "Nepanagar" }));
    const r = run(f, {}, existing);
    expect(shape(r)).toEqual({ customers: 41, pledges: 60, items: 60, steps: 7, decisions: 36, errors: 18 });
    const people = r.openQuestions.find((q) => q.id === "DUPLICATE_PEOPLE")?.peopleRows ?? [];
    expect(people.filter((row) => row.differs === "existing")).toHaveLength(5);
    expect(people.filter((row) => row.differs === "address")).toHaveLength(12);
  });
});

describe("2_jeweller_contacts_masked.xlsx", () => {
  let f: Loaded;
  beforeAll(async () => {
    f = await load("2_jeweller_contacts_masked.xlsx");
  });

  it("before any answer: 55 customers, no pledges; 3 steps, 8 decisions", () => {
    const r = run(f);
    expect(shape(r)).toEqual({ customers: 55, pledges: 0, items: 0, steps: 3, decisions: 8, errors: 0 });
    expect(r.openQuestions.map((q) => [q.id, q.decisions])).toEqual([
      ["INVALID_MOBILES", 1],
      ["ADDRESS", 1],
      ["DUPLICATE_PEOPLE", 6],
    ]);
    expect(r.openQuestions[0]?.message).toBe("55 mobile numbers aren't valid. Import those customers without a mobile?");
  });

  it("with the fixture answers: 49 customers, nothing left", () => {
    expect(shape(run(f, fixtureAnswers(f)))).toEqual({ customers: 49, pledges: 0, items: 0, steps: 0, decisions: 0, errors: 0 });
  });

  it("answering No keeps the masked mobiles as row errors", () => {
    const r = run(f, { invalidMobiles: false });
    expect(r.counts.errors).toBe(55);
    expect(r.openQuestions.map((q) => q.id)).toEqual(["ADDRESS", "DUPLICATE_PEOPLE"]);
  });
});

describe("3_jeweller_contacts_dirty.csv", () => {
  let f: Loaded;
  beforeAll(async () => {
    f = await load("3_jeweller_contacts_dirty.csv");
  });

  it("before any answer: 54 customers, no pledges; 3 steps, 15 decisions", () => {
    const r = run(f);
    expect(shape(r)).toEqual({ customers: 54, pledges: 0, items: 0, steps: 3, decisions: 15, errors: 0 });
    expect(r.openQuestions.map((q) => [q.id, q.decisions])).toEqual([
      ["INVALID_MOBILES", 1],
      ["ADDRESS", 1],
      ["DUPLICATE_PEOPLE", 13],
    ]);
    expect(r.openQuestions[0]?.message).toBe("60 mobile numbers aren't valid. Import those customers without a mobile?");
  });

  it("with the fixture answers: 38 customers, nothing left", () => {
    expect(shape(run(f, fixtureAnswers(f)))).toEqual({ customers: 38, pledges: 0, items: 0, steps: 0, decisions: 0, errors: 0 });
  });
});

describe("4_messy_ledger_hindi.xlsx", () => {
  let f: Loaded;
  beforeAll(async () => {
    f = await load("4_messy_ledger_hindi.xlsx");
  });

  it("before any answer: 36 customers, 58 pledges, 58 items; 8 steps, 37 decisions", () => {
    const r = run(f);
    expect(shape(r)).toEqual({ customers: 36, pledges: 58, items: 58, steps: 8, decisions: 37, errors: 6 });
    expect(r.openQuestions.map((q) => [q.id, q.decisions])).toEqual([
      ["REGION", 1],
      ["SINGLE_WEIGHT", 1],
      ["PURITY", 1],
      ["RATE_UNIT", 1],
      ["COMPOUNDING", 1],
      ["DURATION", 1],
      ["ITEM_SETUP", 16],
      ["DUPLICATE_PEOPLE", 15],
    ]);
    expect(r.counts).toMatchObject({ itemTypeDecisions: 9, rowQuestions: 0, notices: 0 });
    expect(r.openQuestions.find((q) => q.id === "DURATION")?.options).toEqual([
      "Periods of 15 days",
      "Days",
      "Months",
      "Do not import this column",
    ]);
  });

  it("the shop column is filled down; status: 35 RELEASED, 23 ACTIVE; errors are the 4 blank names and 2 zero rates", () => {
    const r = run(f);
    const status = new Map<unknown, number>();
    for (const p of r.pledges) status.set(p.data.status, (status.get(p.data.status) ?? 0) + 1);
    expect(Object.fromEntries(status)).toEqual({ RELEASED: 35, ACTIVE: 23 });
    const fields = [...r.customers.flatMap((c) => c.issues), ...r.pledges.flatMap((p) => p.issues)].map((i) => i.field).sort();
    expect(fields).toEqual(["interestRate", "interestRate", "name", "name", "name", "name"]);
  });

  it("with the fixture answers: nothing left; 15-day periods become months", () => {
    const r = run(f, fixtureAnswers(f));
    expect(shape(r)).toEqual({ customers: 36, pledges: 58, items: 58, steps: 0, decisions: 0, errors: 6 });
    // Tops / टॉप्स is pre-selected as Earrings (owner rule): 7 new types, not 8.
    expect(r.newItemTypes).toHaveLength(7);
    const months = r.pledges.map((p) => p.data.durationMonths).filter((v) => v !== undefined);
    expect(months).toHaveLength(35);
    expect(months.slice(0, 8)).toEqual(["0.5", "5", "0.5", "0.5", "2.5", "0.5", "0.5", "1"]);
  });
});
