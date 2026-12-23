// The Item types step (owner decisions D1-D6, A1-A12, 2026-12-02), in staging:
// one line per distinct item text, the shared type list, joining by name, the
// row's own type winning over its line, purity per type and metal, and what
// blocks. Pure: no database.

import { describe, expect, it } from "vitest";
import type { FieldKey } from "../../../lib/import/ai/fields";
import type { CellValue, Table } from "../../../lib/import/parse";
import {
  type CatalogueItemType,
  type FileAnswers,
  type RowChanges,
  type StageResult,
  getImportBlockers,
  stageImport,
} from "../../../lib/import/stage";
import { OWN_TYPE_GONE } from "../../../lib/import/stage/itemTypes";
import { typeKey as typeKeyOf } from "../../../lib/import/stage/itemType";
import { MAX_ANSWER_KEY } from "../../../lib/import/stage/types";
import { AnswersPatchSchema } from "../../../lib/import/review/schemas";
import { type Drafts, buildItemTypesPatch } from "../../../lib/import/ui/itemTypeDrafts";
import { CATALOGUE, FULL_HEADERS, FULL_MAPPING, NOW, fullRow, mapping, table } from "./helpers";

const perPledge = mapping("ROW_PER_PLEDGE", FULL_MAPPING);
const noPurity = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.purity": null });

function run(
  t: Table,
  answers: FileAnswers = {},
  changes: RowChanges = {},
  itemTypes: CatalogueItemType[] = CATALOGUE,
  m = perPledge,
): StageResult {
  return stageImport({ table: t, merges: [], mapping: m, answers, context: { itemTypes, existingCustomers: [] }, rowChanges: changes, now: NOW });
}

/** One pledge per row, each with its own number, holding the given item texts. */
const items = (...texts: CellValue[]): Table => table(FULL_HEADERS, texts.map((Item, i) => fullRow({ No: `P-${i}`, Item })));
const ownType = (byRow: Record<number, string | null>): RowChanges => ({
  overrides: new Map(Object.entries(byRow).map(([row, value]) => [Number(row), { "item.itemType": value } as Partial<Record<FieldKey, CellValue>>])),
});
const itemsOf = (r: StageResult) => r.pledges.flatMap((p) => p.items);
const lineOf = (r: StageResult, key: string) => r.itemTypeLines.find((line) => line.key === key);
const itemSetup = (r: StageResult) => r.openQuestions.find((q) => q.id === "ITEM_SETUP");
const withCustom = (...labels: string[]): CatalogueItemType[] => [...CATALOGUE, ...labels.map((label, i) => ({ id: `c${i}`, label, isDefault: false }))];

describe("lines: every distinct item text, in sheet order (D1, A3, A4, A9)", () => {
  it("auto-matched texts have a line too, decided, and are not decisions", () => {
    const r = run(items("Kamarbandh", "Chain", "चांदी चैन १", "Payel", "gold chain 2"));
    expect(r.itemTypeLines.map((line) => [line.key, line.decided, line.labels, line.needsType])).toEqual([
      ["kamarbandh", null, [], true],
      ["chain", "AUTO", ["Chain"], false],
      ["anklet", "AUTO", ["Anklet"], false],
    ]);
    expect(itemSetup(r)?.decisions).toBe(1);
    expect(r.counts.itemTypeDecisions).toBe(1);
  });

  it("a line shows its text as first written, the cleaned name, its spellings, rows and up to 3 example rows", () => {
    const r = run(items("Sone ki chain 2 tola", "sone ki chain 3 tola", "Sone ki chain 2 tola", "SONE KI CHAIN", "Ring"));
    expect(lineOf(r, "ki chain tola")).toMatchObject({
      text: "Sone ki chain 2 tola",
      cleaned: "ki chain tola",
      otherSpellings: 1,
      rowCount: 3,
      exampleRows: [2, 3, 4],
    });
    expect(lineOf(r, "ki chain")).toMatchObject({ text: "SONE KI CHAIN", rowCount: 1, exampleRows: [5] });
  });

  it("an open line keeps its suggestion (tops → Earrings), never applied without an answer", () => {
    const r = run(items("Tops jodi"));
    expect(lineOf(r, "tops")).toMatchObject({ decided: null, needsType: true, suggestedType: "Earrings" });
    expect(itemsOf(r)[0]?.data.itemType).toBeUndefined();
    expect(getImportBlockers(r).blocked).toBe(true);
  });

  it("customers only: no lines, no Item setup step", () => {
    const r = run(items("Kamarbandh"), {}, {}, CATALOGUE, mapping("CUSTOMERS_ONLY", FULL_MAPPING));
    expect(r.itemTypeLines).toEqual([]);
    expect(itemSetup(r)).toBeUndefined();
  });

  it("several items in one cell, or no type words: no line, fixed on the row", () => {
    const r = run(items("Ring, Chain + Payal", "22 (N)"));
    expect(r.itemTypeLines).toEqual([]);
    expect(itemsOf(r).map((item) => item.issues.map((issue) => issue.message))).toEqual([["Choose the item type"], ["Choose the item type"]]);
  });
});

describe("answers: existing type, new type, joining (D1, D2)", () => {
  it("an existing type, written in any case or spacing", () => {
    const r = run(items("Kamarbandh"), { itemTypes: { kamarbandh: { action: "MAP", label: " other " } } });
    expect(lineOf(r, "kamarbandh")).toMatchObject({ decided: "MAP", labels: ["Other"], needsType: false });
    expect(itemsOf(r)[0]?.data.itemType).toBe("Other");
    expect(itemSetup(r)).toBeUndefined();
  });

  it("an existing type that was deleted since: the line is open again and blocks", () => {
    const r = run(items("Kamarbandh"), { itemTypes: { kamarbandh: { action: "MAP", label: "Deleted Type" } } });
    expect(lineOf(r, "kamarbandh")).toMatchObject({ decided: null, needsType: true });
    expect(getImportBlockers(r).blocked).toBe(true);
  });

  it("a new name that is a type the shop has joins it, in the shop's spelling, and is not created", () => {
    const r = run(items("Sone ki chain 2 tola"), { itemTypes: { "ki chain tola": { action: "CREATE", label: "  CHAIN " } } });
    expect(lineOf(r, "ki chain tola")).toMatchObject({ decided: "CREATE", labels: ["Chain"], name: "CHAIN", joins: { label: "Chain", source: "STANDARD" } });
    expect(r.newItemTypes).toEqual([]);
    expect(itemsOf(r)[0]?.data.itemType).toBe("Chain");
  });

  it("two lines giving the same name (any case, spacing, Unicode form) make one new type; each shows it shares", () => {
    const nfd = "कड़ा".normalize("NFD");
    const r = run(items("Kamarbandh", "Hasli"), {
      itemTypes: { kamarbandh: { action: "CREATE", label: "कड़ा Set" }, hasli: { action: "CREATE", label: ` ${nfd}   set` } },
    });
    expect(r.newItemTypes).toEqual(["कड़ा Set"]);
    expect(itemsOf(r).map((item) => item.data.itemType)).toEqual(["कड़ा Set", "कड़ा Set"]);
    expect(r.itemTypeLines.map((line) => line.sharedWith)).toEqual([1, 1]);
    expect(r.itemTypeList.filter((entry) => entry.source === "NEW")).toEqual([{ label: "कड़ा Set", source: "NEW" }]);
  });

  it("renaming one of two lines that share a name changes only that line; the other still makes the old type (A6)", () => {
    const r = run(items("Kamarbandh", "Hasli"), {
      itemTypes: { kamarbandh: { action: "CREATE", label: "Gold Set" }, hasli: { action: "CREATE", label: "Silver Set" } },
    });
    expect(r.newItemTypes).toEqual(["Gold Set", "Silver Set"]);
    expect(r.itemTypeLines.map((line) => line.sharedWith)).toEqual([0, 0]);
  });

  it("a type of this import can be chosen by name on another line", () => {
    const r = run(items("Kamarbandh", "Hasli"), {
      itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" }, hasli: { action: "MAP", label: "jhumka" } },
    });
    expect(lineOf(r, "hasli")).toMatchObject({ decided: "MAP", labels: ["Jhumka"] });
    expect(r.newItemTypes).toEqual(["Jhumka"]);
  });

  it("an answer replaces an automatic match: Payel was read as Anklet, the owner makes it Payal (A3)", () => {
    const r = run(items("Payel", "payal jodi"), { itemTypes: { anklet: { action: "CREATE", label: "Payal" } } });
    expect(lineOf(r, "anklet")).toMatchObject({ decided: "CREATE", labels: ["Payal"], otherSpellings: 1 });
    expect(itemsOf(r).map((item) => item.data.itemType)).toEqual(["Payal", "Payal"]);
    // The item name stays as written in the file (A10).
    expect(itemsOf(r).map((item) => item.data.itemName)).toEqual(["Payel", "payal jodi"]);
  });

  it("the shared list: standard types, then the shop's, then this import's new ones, each name once", () => {
    const r = run(items("Kamarbandh"), { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } }, {}, withCustom("Nath Set", "nath  set"));
    expect(r.itemTypeList.map((entry) => entry.source)).toEqual([...CATALOGUE.map(() => "STANDARD"), "YOURS", "NEW"]);
    expect(r.itemTypeList.filter((entry) => entry.source !== "STANDARD").map((entry) => entry.label)).toEqual(["Nath Set", "Kamarbandh"]);
  });

  it("a type the shop's list holds twice: one is used every time, and the line says so", () => {
    const r = run(items("Kamarbandh"), { itemTypes: { kamarbandh: { action: "MAP", label: "NATH SET" } } }, {}, withCustom("nath  set", "Nath Set"));
    expect(lineOf(r, "kamarbandh")).toMatchObject({ labels: ["nath  set"], duplicateInCatalogue: true });
  });
});

describe("twin types (A7)", () => {
  const catalogue = withCustom("Payal");

  it("spelled like a type: that type; otherwise the line is open and names the types that fit", () => {
    const r = run(items("payal", "पायल"), {}, {}, catalogue);
    // Both texts are one line (same typeKey); "पायल" is a tie, so the line needs a choice.
    expect(lineOf(r, "anklet")).toMatchObject({ decided: null, needsType: true, tie: ["Anklet", "Payal"] });
    expect(lineOf(r, "anklet")?.suggestedType).toBeUndefined();
    expect(itemsOf(r).map((item) => item.data.itemType)).toEqual(["Payal", undefined]);
  });

  it("answered, every row of the line gets the answer", () => {
    const r = run(items("payal", "पायल"), { itemTypes: { anklet: { action: "MAP", label: "Anklet" } } }, {}, catalogue);
    expect(itemsOf(r).map((item) => item.data.itemType)).toEqual(["Anklet", "Anklet"]);
  });
});

describe("the row's own type (A1, D3, D6)", () => {
  it("wins over its line, also after the line changes; the line counts it", () => {
    const t = items("Kamarbandh", "Kamarbandh", "Kamarbandh");
    const first = run(t, { itemTypes: { kamarbandh: { action: "MAP", label: "Other" } } }, ownType({ 4: "chain" }));
    expect(itemsOf(first).map((item) => [item.data.itemType, item.ownType ?? false])).toEqual([["Other", false], ["Other", false], ["Chain", true]]);
    expect(lineOf(first, "kamarbandh")?.ownChoices).toBe(1);
    const changed = run(t, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } }, ownType({ 4: "chain" }));
    expect(itemsOf(changed).map((item) => item.data.itemType)).toEqual(["Kamarbandh", "Kamarbandh", "Chain"]);
  });

  it("can be one of this import's new types", () => {
    const r = run(items("Kamarbandh", "Hasli"), { itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" }, hasli: { action: "MAP", label: "Necklace" } } }, ownType({ 3: "JHUMKA" }));
    expect(itemsOf(r).map((item) => item.data.itemType)).toEqual(["Jhumka", "Jhumka"]);
  });

  it("not in the shared list (deleted, its line excluded, or never a type): an error on the row, which blocks", () => {
    const r = run(items("Ring", "Ring"), {}, ownType({ 3: "Payal" }));
    expect(itemsOf(r)[1]?.issues).toEqual([{ rowRef: "item:3", field: "itemType", kind: "error", message: OWN_TYPE_GONE }]);
    expect(getImportBlockers(r).blocked).toBe(true);
    // A new type whose only line left the import is gone from the list too.
    const excluded = run(items("Kamarbandh", "Ring"), { itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" } } }, {
      ...ownType({ 3: "Jhumka" }),
      exclusions: new Map([[2, "ROW"]]),
    });
    expect(itemsOf(excluded)[0]?.issues.map((issue) => issue.message)).toEqual([OWN_TYPE_GONE]);
  });

  it("every row of a line has its own type: the line needs no choice", () => {
    const r = run(items("Kamarbandh", "Kamarbandh"), {}, ownType({ 2: "Ring", 3: "Chain" }));
    expect(lineOf(r, "kamarbandh")).toMatchObject({ decided: null, needsType: false, ownChoices: 2 });
    expect(itemSetup(r)).toBeUndefined();
    expect(getImportBlockers(r).blocked).toBe(false);
  });

  it("fixes a several-items cell; the item name stays as written (A10)", () => {
    const r = run(items("Ring, Chain"), {}, ownType({ 2: "Ring" }));
    expect(itemsOf(r)[0]).toMatchObject({ data: { itemType: "Ring", itemName: "Ring, Chain" }, issues: [], ownType: true });
  });

  it("a blank choice (an old edit that cleared the cell) is no choice", () => {
    const r = run(items("Ring"), {}, ownType({ 2: null }));
    expect(itemsOf(r)[0]).toMatchObject({ data: { itemType: "Ring" } });
    expect(itemsOf(r)[0]?.ownType).toBeUndefined();
  });

  it("a text lost in export, with the type chosen on the row: only the name is still to fix", () => {
    const r = run(items("?????"), {}, ownType({ 2: "Ring" }));
    expect(itemsOf(r)[0]?.data.itemType).toBe("Ring");
    expect(itemsOf(r)[0]?.issues.map((issue) => issue.field)).toEqual(["itemName"]);
  });

  it("editing the item name never moves the row to another line", () => {
    const r = run(items("Kamarbandh"), {}, { overrides: new Map([[2, { "item.itemName": "Chain" }]]) });
    expect(r.itemTypeLines.map((line) => line.key)).toEqual(["kamarbandh"]);
    expect(itemsOf(r)[0]?.data).toMatchObject({ itemName: "Chain" });
    expect(itemsOf(r)[0]?.data.itemType).toBeUndefined();
  });

  it("an item that is not in a pledge yet takes its own type too", () => {
    const headers = FULL_HEADERS;
    const t = table(headers, [
      fullRow({ No: "A-101", Name: "Ramesh", Item: "Ring" }),
      fullRow({ No: "A-101", Name: "Sita", Town: "Indore", Item: "Ring" }),
      fullRow({ No: "B-200", Name: "Mohan", Item: "Ring" }),
      // No customer, number A-101 (two customers have it), not under an A-101 row: an item to place.
      fullRow({ No: "A-101", Name: null, Town: null, Address: null, Date: null, Amount: null, Item: "Kamarbandh" }),
    ]);
    const r = run(t, {}, ownType({ 5: "Chain" }), CATALOGUE, mapping("ROW_PER_ITEM", FULL_MAPPING));
    expect(r.unplacedItems.map((item) => [item.data.itemType, item.ownType])).toEqual([["Chain", true]]);
    expect(lineOf(r, "kamarbandh")).toMatchObject({ ownChoices: 1, needsType: false });
  });
});

describe("purity per type and metal (D4)", () => {
  const table4 = () => items("Kamarbandh", "Ring");

  it("a row's own type with no purity for its metal yet opens a purity line, which blocks", () => {
    const answers: FileAnswers = { purity: { mode: "TABLE", rows: [{ itemType: "Ring", metal: "GOLD", purity: "91.6" }] } };
    const settled = run(table4(), { ...answers, itemTypes: { kamarbandh: { action: "MAP", label: "Ring" } } }, {}, CATALOGUE, noPurity);
    expect(itemSetup(settled)).toBeUndefined();
    const own = run(table4(), { ...answers, itemTypes: { kamarbandh: { action: "MAP", label: "Ring" } } }, ownType({ 3: "Chain" }), CATALOGUE, noPurity);
    expect(itemSetup(own)?.purityRows).toEqual([{ itemType: "Chain", metal: "GOLD" }]);
    expect(getImportBlockers(own).blocked).toBe(true);
  });

  it("Gold Chain and Silver Chain are separate pairs; a renamed new type is asked again", () => {
    const t = table(FULL_HEADERS, [fullRow({ No: "1", Item: "Kamarbandh", Metal: "Gold" }), fullRow({ No: "2", Item: "Kamarbandh", Metal: "Silver" })]);
    const answers: FileAnswers = {
      purity: { mode: "TABLE", rows: [{ itemType: "Jhumka", metal: "GOLD", purity: "91.6" }] },
      itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" } },
    };
    expect(itemSetup(run(t, answers, {}, CATALOGUE, noPurity))?.purityRows).toEqual([{ itemType: "Jhumka", metal: "SILVER" }]);
    const renamed = run(t, { ...answers, itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumki" } } }, {}, CATALOGUE, noPurity);
    expect(itemSetup(renamed)?.purityRows).toEqual([
      { itemType: "Jhumki", metal: "GOLD" },
      { itemType: "Jhumki", metal: "SILVER" },
    ]);
  });
});

describe("excluded rows", () => {
  it("leave the step; a line with every row excluded disappears; its answer stays for when they come back", () => {
    const t = items("Kamarbandh", "Ring");
    const answers: FileAnswers = { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } };
    const out = run(t, answers, { exclusions: new Map([[2, "ROW"]]) });
    expect(out.itemTypeLines.map((line) => line.key)).toEqual(["ring"]);
    expect(out.newItemTypes).toEqual([]);
    const back = run(t, answers);
    expect(lineOf(back, "kamarbandh")).toMatchObject({ decided: "CREATE", labels: ["Kamarbandh"] });
  });
});

describe("2,000 distinct item texts", () => {
  it("stage into 2,000 lines; the pure staging time is reported", () => {
    const texts = Array.from({ length: 2000 }, (_, i) => `Item ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26) % 26)}${String.fromCharCode(97 + Math.floor(i / 676))} kind`);
    const t = items(...texts);
    run(t); // warm-up
    const started = performance.now();
    const r = run(t);
    const ms = performance.now() - started;
    expect(r.itemTypeLines).toHaveLength(2000);
    expect(itemSetup(r)?.decisions).toBe(2000);
    console.log(`staging 2,000 distinct item texts: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
  }, 30_000);
});

describe("an item text whose key is longer than an answer key may be", () => {
  const long = `Kamarbandh ${"jhumka ".repeat(160)}`.trim();

  it("gets no line and no metal question; its row carries the usual 'Choose the item type' error", () => {
    expect(typeKeyOf(long).length).toBeGreaterThan(MAX_ANSWER_KEY);
    const r = run(items(long, "Kamarbandh"), {}, {}, CATALOGUE, mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.metalType": null }));
    expect(r.itemTypeLines.map((entry) => entry.key)).toEqual(["kamarbandh"]);
    const [first] = itemsOf(r);
    expect(first?.issues.some((issue) => issue.field === "itemType" && issue.message === "Choose the item type")).toBe(true);
    expect(getImportBlockers(r).blocked).toBe(true);
  });

  it("Save never sends a key the server refuses", () => {
    const r = run(items(long, "Kamarbandh", "Hasli"), {}, {}, CATALOGUE, mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.metalType": null }));
    const drafts: Drafts = {
      types: Object.fromEntries(r.itemTypeLines.map((entry) => [entry.key, { mode: "NEW", name: "Jhumka" } as const])),
      metals: Object.fromEntries(r.itemTypeLines.map((entry) => [entry.key, "GOLD" as const])),
      purity: {},
    };
    const built = buildItemTypesPatch(r.itemTypeLines, drafts, r.itemTypeList, new Set(), [], {});
    expect("patch" in built && built.changes).toBe(4);
    if (!("patch" in built)) return;
    expect(AnswersPatchSchema.safeParse(built.patch).success).toBe(true);
  });
});

describe("item texts named like Object.prototype properties", () => {
  const noMetal = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.metalType": null, "item.purity": null });
  const texts = ["constructor", "toString", "__proto__"];

  it("are lines with no answer until one is given; answers by their keys are read like any other", () => {
    const open = run(items(...texts), {}, {}, CATALOGUE, noMetal);
    expect(open.itemTypeLines.map((entry) => [entry.key, entry.decided, entry.needsType, entry.needsMetal])).toEqual([
      ["constructor", null, true, true],
      ["tostring", null, true, true],
      ["proto", null, true, true],
    ]);
    // No answer means no metal: before the fix metalByType["constructor"] read Object's constructor as the metal.
    expect(itemsOf(open).map((item) => item.data.metalType)).toEqual([undefined, undefined, undefined]);
    const other = run(items(...texts), { metalByType: { tostring: "SILVER" }, itemTypes: { tostring: { action: "MAP", label: "Ring" } } }, {}, CATALOGUE, noMetal);
    expect(itemsOf(other).map((item) => item.data.metalType)).toEqual([undefined, "SILVER", undefined]);
    expect(other.itemTypeLines.map((entry) => [entry.key, entry.needsType, entry.needsMetal])).toEqual([
      ["constructor", true, true],
      ["tostring", false, false],
      ["proto", true, true],
    ]);

    const answers = JSON.parse(
      JSON.stringify({
        itemTypes: { constructor: { action: "CREATE", label: "Constructor" }, tostring: { action: "MAP", label: "Ring" }, proto: { action: "CREATE", label: "__proto__" } },
        metalByType: { constructor: "GOLD", tostring: "SILVER", proto: "GOLD" },
        purity: { mode: "TABLE", rows: [{ itemType: "Constructor", metal: "GOLD", purity: "91.6" }, { itemType: "Ring", metal: "SILVER", purity: "80" }, { itemType: "__proto__", metal: "GOLD", purity: "75" }] },
      }),
    ) as FileAnswers;
    const r = run(items(...texts), answers, {}, CATALOGUE, noMetal);
    expect(itemsOf(r).map((item) => [item.data.itemType, item.data.metalType, item.data.purity])).toEqual([
      ["Constructor", "GOLD", "91.6"],
      ["Ring", "SILVER", "80"],
      ["__proto__", "GOLD", "75"],
    ]);
    expect(itemSetup(r)).toBeUndefined();
  });

  it("a status word '__proto__' or 'constructor' is asked, not read from Object.prototype", () => {
    const withStatus = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "pledge.status": "Status" });
    const t = table([...FULL_HEADERS, "Status"], [
      [...fullRow({ No: "P-1" }), "constructor"],
      [...fullRow({ No: "P-2" }), "__proto__"],
    ]);
    const open = run(t, {}, {}, CATALOGUE, withStatus);
    expect(open.pledges.every((pledge) => pledge.data.status === "ACTIVE")).toBe(true);
    const answered = run(t, JSON.parse('{"statusValues":{"constructor":"SOLD","__proto__":"RELEASED"}}') as FileAnswers, {}, CATALOGUE, withStatus);
    expect(answered.pledges.map((pledge) => pledge.data.status)).toEqual(["SOLD", "RELEASED"]);
  });
});

describe("the Item types step's row count", () => {
  it("includes rows waiting only for a purity, once each, also a row with its own type and no line", () => {
    const t = table(FULL_HEADERS, [
      fullRow({ No: "1", Item: "Ring", Metal: "Gold" }),
      fullRow({ No: "2", Item: "Ring", Metal: "Gold" }),
      fullRow({ No: "3", Item: "Chain", Metal: "Silver" }),
      fullRow({ No: "4", Item: "Kamarbandh", Metal: "Gold" }),
      fullRow({ No: "5", Item: "Ring, Chain", Metal: "Gold" }),
    ]);
    const answers: FileAnswers = { purity: { mode: "TABLE", rows: [{ itemType: "Chain", metal: "SILVER", purity: "80" }] } };
    const r = run(t, answers, ownType({ 6: "Bracelet" }), CATALOGUE, noPurity);
    // Ring·Gold (2 rows, purity only), Kamarbandh (type), Bracelet·Gold (own type, purity only); Chain·Silver is set.
    expect(itemSetup(r)?.purityRows).toEqual([
      { itemType: "Ring", metal: "GOLD" },
      { itemType: "Bracelet", metal: "GOLD" },
    ]);
    expect(itemSetup(r)?.rowCount).toBe(4);
    expect(itemSetup(r)?.decisions).toBe(3);
  });
});

describe("O3: only the gold and the silver type of one name fit, the metal unknown", () => {
  const twins = withCustom("Gold Chain", "Silver Chain");
  const noMetal = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.metalType": null });

  it("only the metal is asked: one decision, no type decision, and the import stays blocked", () => {
    const r = run(items("Chain", "chain 2"), {}, {}, twins.filter((type) => type.label !== "Chain"), noMetal);
    expect(lineOf(r, "chain")).toMatchObject({ needsType: false, needsMetal: true, decided: null, labels: [], metalVariants: { GOLD: "Gold Chain", SILVER: "Silver Chain" } });
    expect(itemSetup(r)?.decisions).toBe(1);
    expect(itemSetup(r)?.rowCount).toBe(2);
    expect(r.counts.itemTypeDecisions).toBe(0);
    expect(getImportBlockers(r).blocked).toBe(true);
  });

  it("the metal answer picks the type; a type chosen by hand still wins", () => {
    const catalogue = twins.filter((type) => type.label !== "Chain");
    const gold = run(items("Chain", "chain 2"), { metalByType: { chain: "GOLD" } }, {}, catalogue, noMetal);
    expect(lineOf(gold, "chain")).toMatchObject({ decided: "AUTO", labels: ["Gold Chain"], needsType: false, needsMetal: false });
    expect(lineOf(gold, "chain")?.metalVariants).toBeUndefined();
    expect(itemsOf(gold).map((item) => item.data.itemType)).toEqual(["Gold Chain", "Gold Chain"]);
    expect(itemSetup(gold)).toBeUndefined();
    const silver = run(items("Chain"), { metalByType: { chain: "SILVER" } }, {}, catalogue, noMetal);
    expect(itemsOf(silver)[0]?.data.itemType).toBe("Silver Chain");
    const byHand = run(items("Chain"), { itemTypes: { chain: { action: "MAP", label: "Silver Chain" } }, metalByType: { chain: "GOLD" } }, {}, catalogue, noMetal);
    expect(itemsOf(byHand)[0]?.data).toMatchObject({ itemType: "Silver Chain", metalType: "GOLD" });
    const handOnly = run(items("Chain"), { itemTypes: { chain: { action: "MAP", label: "Gold Chain" } } }, {}, catalogue, noMetal);
    expect(lineOf(handOnly, "chain")).toMatchObject({ decided: "MAP", needsType: false, needsMetal: true });
    expect(lineOf(handOnly, "chain")?.metalVariants).toBeUndefined();
    expect(itemSetup(handOnly)?.decisions).toBe(1);
  });

  it("not when a plain type also fits, when one metal has two types, or when the metal cell is not a metal", () => {
    const plain = run(items("Chain"), {}, {}, twins, noMetal);
    expect(lineOf(plain, "chain")).toMatchObject({ decided: "AUTO", labels: ["Chain"], needsMetal: true });
    const onlyGold = run(items("Chain"), {}, {}, [...CATALOGUE.filter((type) => type.label !== "Chain"), { id: "g", label: "Gold Chain", isDefault: false }], noMetal);
    expect(lineOf(onlyGold, "chain")).toMatchObject({ needsType: true, needsMetal: true });
    expect(lineOf(onlyGold, "chain")?.metalVariants).toBeUndefined();
    const failed = run(table(FULL_HEADERS, [fullRow({ Item: "Chain", Metal: "Copper" })]), {}, {}, twins.filter((type) => type.label !== "Chain"));
    expect(lineOf(failed, "chain")).toMatchObject({ needsType: true, needsMetal: false });
  });
});

describe("O2: a line with gold and silver rows", () => {
  it("is marked, counting only rows that follow the line", () => {
    const t = table(FULL_HEADERS, [
      fullRow({ No: "1", Item: "Kamarbandh", Metal: "Gold" }),
      fullRow({ No: "2", Item: "Kamarbandh", Metal: "Silver" }),
      fullRow({ No: "3", Item: "Hasli", Metal: "Gold" }),
      fullRow({ No: "4", Item: "Hasli", Metal: "Silver" }),
    ]);
    const r = run(t, {}, ownType({ 5: "Chain" }));
    expect(lineOf(r, "kamarbandh")?.bothMetals).toBe(true);
    expect(lineOf(r, "hasli")?.bothMetals).toBeUndefined();
    expect(run(items("Kamarbandh", "Kamarbandh")).itemTypeLines[0]?.bothMetals).toBeUndefined();
  });
});
