// The owner's row decisions (edits, row answers, exclusions, placements) are
// inputs of every staging run, so a later answer or re-stage never wipes them.

import { describe, expect, it } from "vitest";
import type { FieldKey } from "../../../lib/import/ai/fields";
import type { CellValue, Table } from "../../../lib/import/parse";
import {
  type FileAnswers,
  type RowChanges,
  type StageResult,
  getImportBlockers,
  stageImport,
  suggestType,
} from "../../../lib/import/stage";
import type { ColumnMapping } from "../../../lib/import/ai/mappingSchema";
import { CATALOGUE, FULL_HEADERS, FULL_MAPPING, NOW, fullRow, mapping, table } from "./helpers";

const perPledge = mapping("ROW_PER_PLEDGE", FULL_MAPPING);
const perItem = mapping("ROW_PER_ITEM", FULL_MAPPING);

type Edits = Record<number, Partial<Record<FieldKey, CellValue>>>;
const overrides = (edits: Edits) => new Map(Object.entries(edits).map(([row, fields]) => [Number(row), fields]));

function run(t: Table, m: ColumnMapping, changes: RowChanges = {}, answers: FileAnswers = {}): StageResult {
  return stageImport({
    table: t,
    merges: [],
    mapping: m,
    answers,
    context: { itemTypes: CATALOGUE, existingCustomers: [] },
    rowChanges: changes,
    now: NOW,
  });
}

const issuesOf = (r: StageResult) => [
  ...r.customers.flatMap((c) => c.issues),
  ...r.pledges.flatMap((p) => [...p.issues, ...p.items.flatMap((i) => i.issues)]),
  ...r.unplacedItems.flatMap((i) => i.issues),
];

describe("tops hint", () => {
  it("tops / टॉप्स is suggested as Earrings, never matched", () => {
    expect(suggestType("Tops", CATALOGUE)).toBe("Earrings");
    expect(suggestType("टॉप्स जोड़ी १", CATALOGUE)).toBe("Earrings");
    const r = run(table(FULL_HEADERS, [fullRow({ Item: "Tops" })]), perPledge);
    const line = r.openQuestions.find((q) => q.id === "ITEM_SETUP")?.itemRows?.[0];
    expect(line).toMatchObject({ key: "tops", needsType: true, suggestedType: "Earrings" });
    // Not a match: the item has no type until the owner confirms.
    expect(r.pledges[0]?.items[0]?.data.itemType).toBeUndefined();
  });

  it("no suggestion when the text also names another type", () => {
    expect(suggestType("Ring tops", CATALOGUE)).toBeNull();
  });
});

describe("edits (overrides)", () => {
  it("an edit replaces the file value, is normalized and validated, and raw keeps the file's value", () => {
    const t = table(FULL_HEADERS, [fullRow({ Amount: "abc" })]);
    expect(run(t, perPledge).counts.errors).toBe(1);
    const r = run(t, perPledge, { overrides: overrides({ 2: { "pledge.loanAmount": "7,500" } }) });
    expect(r.counts.errors).toBe(0);
    expect(r.pledges[0]?.data.loanAmount).toBe("7500");
    expect(r.pledges[0]?.raw.loanAmount).toBe("abc");
  });

  it("an invalid edit is an error like an invalid file value", () => {
    const r = run(table(FULL_HEADERS, [fullRow()]), perPledge, { overrides: overrides({ 2: { "pledge.loanAmount": "x" } }) });
    expect(issuesOf(r).map((i) => i.field)).toEqual(["loanAmount"]);
  });

  it("an edit survives later answers: the same overrides with more answers give the same value", () => {
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.purity": null });
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Lata" })]);
    const changes = { overrides: overrides({ 2: { "customer.name": "Ramesh Patel" } }) };
    const before = run(t, m, changes);
    expect(before.openQuestions.map((q) => q.id)).toEqual(["PURITY"]);
    const after = run(t, m, changes, { purity: { mode: "DEFAULT", gold: "91.6", silver: "92.5" } });
    expect(after.openQuestions).toEqual([]);
    expect(after.customers[0]?.data.name).toBe("Ramesh Patel");
  });

  it("a field with no column: the edited row uses its edit, the other rows the file-wide answer", () => {
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.purity": null, "pledge.interestRate": null });
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Lata" })]);
    const answers: FileAnswers = { purity: { mode: "DEFAULT", gold: "91.6", silver: "92.5" }, interestRate: "24" };
    const r = run(t, m, { overrides: overrides({ 2: { "item.purity": "75", "pledge.interestRate": "18" } }) }, answers);
    expect(r.counts.errors).toBe(0);
    expect(r.pledges.map((p) => p.items[0]?.data.purity)).toEqual(["75", "91.6"]);
    expect(r.pledges.map((p) => p.data.interestRate)).toEqual(["18", "24"]);
  });

  it("an edited rate is percent per year even when the column is per month", () => {
    const t = table(FULL_HEADERS, [fullRow({ Rate: "2" }), fullRow({ No: "A-102", Name: "Lata", Rate: "1.5" })]);
    const r = run(t, perPledge, { overrides: overrides({ 2: { "pledge.interestRate": "30" } }) }, { rateUnit: "MONTHLY" });
    expect(r.pledges.map((p) => p.data.interestRate)).toEqual(["30", "18"]);
  });

  it("one edit never changes how the other rows are read: the 1, 2, 3 counter stays a counter", () => {
    const t = table(FULL_HEADERS, [fullRow({ No: "1" }), fullRow({ No: "2", Name: "Lata" }), fullRow({ No: "3", Name: "Gita" })]);
    const r = run(t, perPledge, { overrides: overrides({ 3: { "pledge.pledgeRef": "A-7" } }) });
    expect(r.pledges.map((p) => p.pledgeRef)).toEqual(["row-2", "A-7", "row-4"]);
  });

  it("an edited region on a file with no region column does not open a 'same person?' line", () => {
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "customer.region": null });
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102" })]);
    const r = run(t, m, { overrides: overrides({ 2: { "customer.region": "Sanawad" } }) }, { region: { mode: "ONE", value: "Khargone" } });
    expect(r.openQuestions).toEqual([]);
    expect(r.customers).toHaveLength(1);
    expect(r.customers[0]?.data.region).toBe("Sanawad");
  });
});

describe("row answers", () => {
  it("heavy gold item: 'it is in grams' removes the question; the answer is dropped by nothing else", () => {
    const t = table(FULL_HEADERS, [fullRow({ Gross: "6000", Net: "5500" })]);
    expect(run(t, perPledge).counts.rowQuestions).toBe(1);
    const r = run(t, perPledge, { rowAnswers: new Map([[2, { "item.grossWeight": "GRAMS" }]]) });
    expect(r.counts.rowQuestions).toBe(0);
    expect(getImportBlockers(r).blocked).toBe(false);
  });

  it("ambiguous purity cell: the chosen reading is applied", () => {
    const t = table(FULL_HEADERS, [fullRow({ Purity: "30" })]);
    expect(run(t, perPledge).counts.rowQuestions).toBe(1);
    const r = run(t, perPledge, { rowAnswers: new Map([[2, { "item.purity": "percent" }]]) });
    expect(r.counts.rowQuestions).toBe(0);
    expect(r.pledges[0]?.items[0]?.data.purity).toBe("30");
  });

  it("two mobiles in one cell: the chosen number saved as an edit removes the question", () => {
    const headers = [...FULL_HEADERS, "Mobile"];
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "customer.mobile": "Mobile" });
    const t = table(headers, [[...fullRow(), "9876543210 / 9123456789"]]);
    expect(run(t, m).counts.rowQuestions).toBe(1);
    const r = run(t, m, { overrides: overrides({ 2: { "customer.mobile": "9123456789" } }) });
    expect(r.counts.rowQuestions).toBe(0);
    expect(r.customers[0]?.data.mobile).toBe("9123456789");
  });

  it("two mobiles next to the name (no mobile column): the choice also cleans the name", () => {
    const t = table(FULL_HEADERS, [fullRow({ Name: "Ramesh Barde 9876543210 9123456789" })]);
    expect(run(t, perPledge).counts.rowQuestions).toBe(1);
    const r = run(t, perPledge, { overrides: overrides({ 2: { "customer.mobile": "9876543210" } }) });
    expect(r.counts.rowQuestions).toBe(0);
    expect(r.customers[0]?.data).toMatchObject({ name: "Ramesh Barde", mobile: "9876543210" });
  });
});

describe("exclusions", () => {
  it("an excluded row stages no customer and no pledge, and its errors and questions are gone", () => {
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Lata", Amount: "abc", Item: "Tops" })]);
    const open = run(t, perPledge);
    expect(open.counts).toMatchObject({ customers: 2, pledges: 2, errors: 1, fileQuestions: 1 });
    const r = run(t, perPledge, { exclusions: new Map([[3, "ROW"]]) });
    expect(r.counts).toMatchObject({ customers: 1, pledges: 1, errors: 0, fileQuestions: 0 });
    expect(getImportBlockers(r).blocked).toBe(false);
  });

  it("a continuation row under an excluded row never joins the pledge above it", () => {
    const blank = { No: null, Name: null, Town: null, Address: null, Date: null, Amount: null, Rate: null, Compounding: null };
    const t = table(FULL_HEADERS, [
      fullRow({ No: "A-101" }),
      fullRow({ No: "A-102", Name: "Lata" }),
      fullRow({ ...blank, Item: "Chain" }),
    ]);
    const m = mapping("ROW_PER_ITEM", { ...FULL_MAPPING, "pledge.pledgeRef": null });
    const r = run(t, m, { exclusions: new Map([[3, "ROW"]]) }, { groupItemRows: true });
    // Row 4 continued Lata's pledge. It must not become an item of Ramesh's pledge.
    expect(r.pledges[0]?.items).toHaveLength(1);
    expect(getImportBlockers(r).blocked).toBe(true);
  });

  it("ITEM scope drops one item and keeps the pledge", () => {
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ Item: "Chain" }), fullRow({ Item: "Pendant" })]);
    const r = run(t, perItem, { exclusions: new Map([[2, "ITEM"]]) });
    expect(r.counts).toMatchObject({ pledges: 1, items: 2, errors: 0 });
    expect(r.pledges[0]?.items.map((i) => i.data.itemType)).toEqual(["Chain", "Pendant"]);
    expect(r.pledges[0]?.data.loanAmount).toBe("5000");
  });
});

describe("placements", () => {
  const blankCustomer = { Name: null, Town: null, Address: null };
  const rows = [
    fullRow({ No: "A-101" }),
    fullRow({ No: "A-101", Name: "Suresh Patel", Item: "Chain" }),
    fullRow({ No: "A-102", Name: "Lata" }),
    fullRow({ No: "A-101", ...blankCustomer, Item: "Pendant" }),
  ];

  it("an unplaced item lists the pledges it can go to", () => {
    const r = run(table(FULL_HEADERS, rows), perItem);
    expect(r.unplacedItems).toHaveLength(1);
    expect(r.unplacedItems[0]?.candidates.map((c) => c.rowRef)).toEqual(["pledge:2", "pledge:3"]);
  });

  it("placing it puts the item into that pledge and clears the blocker", () => {
    const r = run(table(FULL_HEADERS, rows), perItem, { placements: new Map([[5, 3]]) });
    expect(r.unplacedItems).toEqual([]);
    expect(r.pledges.find((p) => p.rowRef === "pledge:3")?.items.map((i) => i.data.itemType)).toEqual(["Chain", "Pendant"]);
    expect(getImportBlockers(r).unplacedItems).toBe(0);
  });

  it("a placement into a pledge that does not carry the number is ignored", () => {
    const r = run(table(FULL_HEADERS, rows), perItem, { placements: new Map([[5, 4]]) });
    expect(r.unplacedItems).toHaveLength(1);
  });
});

describe("no row changes", () => {
  it("an empty rowChanges gives the same result as none", () => {
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Lata", Item: "Tops" })]);
    const context = { itemTypes: CATALOGUE, existingCustomers: [] };
    const base = { table: t, merges: [], mapping: perPledge, answers: {}, context, now: NOW };
    expect(stageImport({ ...base, rowChanges: {} })).toEqual(stageImport(base));
  });
});
