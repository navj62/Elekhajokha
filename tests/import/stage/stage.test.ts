// Staging engine (Phase 3): mapping + normalizers + grouping + questions.
// Sample-file numbers live in samples.stage.test.ts (owned by the product owner).

import { describe, expect, it } from "vitest";
import {
  allSmallCounts,
  cleanItemText,
  daysToMonths,
  detectMetal,
  fillDownMerges,
  headerNumber,
  isDayColumn,
  isPlainCounter,
  lastAddressPart,
  looksLikeSeveralItems,
  matchCatalogue,
  suggestType,
  typeKey,
  samePersonAddressSubject,
  samePersonRegionSubject,
  type StageResult,
} from "../../../lib/import/stage";
import { CATALOGUE, FULL_HEADERS, FULL_MAPPING, fullRow, mapping, questionIds, stage, table } from "./helpers";

/** The lines of the Item types step that still need a type or a metal, as the Item setup table listed them. */
const openLines = (r: StageResult) =>
  r.itemTypeLines
    .filter((line) => line.needsType || line.needsMetal)
    .map((line) => ({ key: line.key, text: line.cleaned, rowCount: line.rowCount, needsType: line.needsType, needsMetal: line.needsMetal }));

describe("helpers", () => {
  it("fills vertical merged ranges down, and only those", () => {
    const rows = [
      { rowNumber: 6, cells: ["Shop A", "x"] },
      { rowNumber: 7, cells: [null, "y"] },
      { rowNumber: 8, cells: [null, null] },
      { rowNumber: 9, cells: [null, "z"] },
    ];
    const filled = fillDownMerges(rows, [
      { top: 6, left: 1, bottom: 8, right: 1 },
      { top: 9, left: 1, bottom: 9, right: 2 }, // horizontal: ignored
      { top: 4, left: 2, bottom: 7, right: 2 }, // starts above the data: ignored
    ]);
    expect(filled.map((r) => r.cells[0])).toEqual(["Shop A", "Shop A", "Shop A", null]);
    expect(filled[2]?.cells[1]).toBeNull();
    expect(rows[1]?.cells[0]).toBeNull(); // input untouched
  });

  it("recognises a plain 1, 2, 3 counter", () => {
    expect(isPlainCounter([1, 2, 3])).toBe(true);
    expect(isPlainCounter(["१", "२", "३"])).toBe(true);
    expect(isPlainCounter([1, 2, 4])).toBe(false);
    expect(isPlainCounter(["31211", "31217"])).toBe(false);
    expect(isPlainCounter([1])).toBe(false);
  });

  it("detects the metal from item words, never from both", () => {
    expect(detectMetal("सोना एरिंग जोड़ी १")).toBe("GOLD");
    expect(detectMetal("सोने की चैन")).toBe("GOLD");
    expect(detectMetal("चाँदी पायल")).toBe("SILVER");
    expect(detectMetal("Silver chain")).toBe("SILVER");
    expect(detectMetal("chandi payal")).toBe("SILVER");
    expect(detectMetal("Ring")).toBeNull();
    expect(detectMetal("gold and silver set")).toBeNull();
    expect(detectMetal("Golden Temple")).toBeNull();
  });

  it("cleans item text and matches the catalogue", () => {
    expect(cleanItemText("चांदी चैन १")).toBe("चैन");
    expect(cleanItemText("gold chain")).toBe("chain");
    expect(cleanItemText("Payal (N)")).toBe("Payal");
    expect(cleanItemText("Pati kada 1 (RS)")).toBe("Pati kada");
    expect(matchCatalogue("chain", CATALOGUE)).toBe("Chain");
    expect(matchCatalogue("bangle  set", CATALOGUE)).toBe("Bangle Set");
    expect(matchCatalogue("फेरवा", CATALOGUE)).toBeNull();
    expect(looksLikeSeveralItems("Ring, Chain")).toBe(true);
    expect(looksLikeSeveralItems("चैन और अंगूठी")).toBe(true);
    expect(looksLikeSeveralItems("payal + kada")).toBe(true);
    expect(looksLikeSeveralItems("Ring & Chain")).toBe(true);
    expect(looksLikeSeveralItems("सोना एरिंग जोड़ी १")).toBe(false);
  });

  it("reads common jewellery words the same in Hindi, English and transliteration", () => {
    expect(matchCatalogue("चांदी चैन १", CATALOGUE)).toBe("Chain");
    expect(matchCatalogue("चेन", CATALOGUE)).toBe("Chain");
    expect(matchCatalogue("Payal (N)", CATALOGUE)).toBe("Anklet");
    expect(matchCatalogue("चांदी पायल जोड़ी १", CATALOGUE)).toBe("Anklet");
    expect(matchCatalogue("सोना एरिंग जोड़ी १", CATALOGUE)).toBe("Earrings");
    expect(matchCatalogue("बाली", CATALOGUE)).toBe("Earrings");
    expect(matchCatalogue("अंगूठी", CATALOGUE)).toBe("Ring");
    expect(matchCatalogue("चांदी ब्रेसलेट १", CATALOGUE)).toBe("Bracelet");
    // Not in the default catalogue: asked, but the two scripts are one line.
    expect(matchCatalogue("Hasli (RS)", CATALOGUE)).toBeNull();
    expect(typeKey("हंसली")).toBe(typeKey("Hasli (RS)"));
    expect(typeKey("सोना टॉप्स जोड़ी १")).toBe(typeKey("Tops jodi 1"));
    expect(typeKey("कडा")).toBe(typeKey("Kada"));
    // More words than the type: only a suggestion.
    expect(matchCatalogue("सोना लेडीज अंगूठी १", CATALOGUE)).toBeNull();
    expect(suggestType("सोना लेडीज अंगूठी १", CATALOGUE)).toBe("Ring");
    expect(suggestType("मंगलसूत्र मणी माला में", CATALOGUE)).toBeNull();
  });

  it("pair words are ignored for matching", () => {
    expect(typeKey("पायल जोड़ी")).toBe("anklet");
    expect(typeKey("payal pair")).toBe("anklet");
    expect(typeKey("Tops jodi 1")).toBe("tops");
  });

  it("a catalogue label that names a metal is chosen by the item's metal", () => {
    const custom = [...CATALOGUE.filter((t) => t.label !== "Chain"), ...["Gold Chain", "Silver Chain"].map((label, i) => ({ id: `c${i}`, label, isDefault: false }))];
    expect(matchCatalogue("चैन", custom, "GOLD")).toBe("Gold Chain");
    expect(matchCatalogue("silver chain", custom, "SILVER")).toBe("Silver Chain");
    expect(matchCatalogue("chain", custom, null)).toBeNull();
    const both = [...custom, { id: "c9", label: "Chain", isDefault: true }];
    expect(matchCatalogue("chain", both, null)).toBe("Chain");
    expect(matchCatalogue("chain", both, "GOLD")).toBe("Gold Chain");
    const goldOnly = custom.filter((t) => t.label !== "Silver Chain");
    expect(matchCatalogue("chain", goldOnly, "SILVER")).toBeNull();
  });

  it("reads day columns and converts days with the plain-days rule", () => {
    expect(isDayColumn("अवधि (१५ दिन)")).toBe(true);
    expect(isDayColumn("No of days")).toBe(true);
    expect(isDayColumn("din")).toBe(true);
    expect(isDayColumn("Duration (months)")).toBe(false);
    expect(isDayColumn("Dinesh")).toBe(false);
    expect(headerNumber("अवधि (१५ दिन)")).toBe(15);
    expect(headerNumber("15 days")).toBe(15);
    expect(headerNumber("days")).toBeNull();
    expect(allSmallCounts(["1", "12", null, "0"])).toBe(true);
    expect(allSmallCounts(["1", "13"])).toBe(false);
    expect(allSmallCounts([null])).toBe(false);
    expect([1, 2, 3, 15, 16, 30, 32, 33, 45, 46, 60, 150].map(daysToMonths)).toEqual([
      "0.5", "0.5", "0.5", "0.5", "1", "1", "1", "1.5", "1.5", "2", "2", "5",
    ]);
  });

  it("takes the last part of an address", () => {
    expect(lastAddressPart("12 Main Road, Ward 4, Khargone")).toBe("Khargone");
    expect(lastAddressPart("Bus Stand")).toBe("Bus Stand");
  });
});

describe("a complete file", () => {
  const m = mapping("ROW_PER_PLEDGE", FULL_MAPPING);

  it("stages with no questions and no errors", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Lata Kushwaha", Item: "silver chain", Metal: null })]), m);
    expect(r.openQuestions).toEqual([]);
    expect(r.totalQuestions).toBe(0);
    expect(r.counts).toMatchObject({ customers: 2, pledges: 2, items: 2, errors: 0 });
    const [first, second] = r.pledges;
    expect(first?.data).toMatchObject({
      pledgeRef: "A-101",
      customerRef: "ramesh barde",
      pledgeDate: "2026-04-03",
      loanAmount: "5000",
      interestRate: "24",
      compoundingDuration: "YEARLY",
      status: "ACTIVE",
    });
    expect(first?.items[0]?.data).toMatchObject({ itemType: "Ring", metalType: "GOLD", grossWeight: "4", netWeight: "3.5", purity: "91.6" });
    // Metal from the item words; type from the cleaned text; name as written.
    expect(second?.items[0]?.data).toMatchObject({ itemType: "Chain", metalType: "SILVER", itemName: "silver chain" });
  });

  it("status: the column when it has a value, else RELEASED with a release date, else ACTIVE", () => {
    const headers = [...FULL_HEADERS, "Released", "Status"];
    const mm = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "pledge.releaseDate": "Released", "pledge.status": "Status" });
    const r = stage(
      table(headers, [
        [...fullRow(), null, null],
        [...fullRow({ No: "A-102" }), "2026-05-01", null],
        [...fullRow({ No: "A-103" }), "0000-00-00", "NULL"],
        [...fullRow({ No: "A-104" }), "2026-05-01", "closed"],
        [...fullRow({ No: "A-105" }), null, "overdue"],
      ]),
      mm,
    );
    expect(r.pledges.map((p) => p.data.status)).toEqual(["ACTIVE", "RELEASED", "ACTIVE", "RELEASED", "ACTIVE"]);
    expect(questionIds(r)).toEqual(["STATUS_VALUE:overdue"]);
    expect(r.counts.errors).toBe(0);
    const answered = stage(table(headers, [[...fullRow(), "2026-05-01", "overdue"]]), mm, { statusValues: { overdue: "RELEASED" } });
    expect(answered.pledges[0]?.data.status).toBe("RELEASED");
    expect(JSON.stringify(answered)).not.toContain("OVERDUE");
  });

  it("reports what the schema rejects once, with a plain message", () => {
    // A second row keeps the Address column non-empty: an entirely empty column is a file-wide question instead.
    const r = stage(
      table(FULL_HEADERS, [fullRow({ Amount: null, Rate: "0", Net: "9", Address: null }), fullRow({ No: "A-102", Name: "Lata Kushwaha" })]),
      m,
    );
    const pledge = r.pledges[0];
    expect(pledge?.issues).toEqual([
      { rowRef: "pledge:2", field: "interestRate", kind: "error", message: "Interest rate must be greater than 0" },
      { rowRef: "pledge:2", field: "loanAmount", kind: "error", message: "This field is required" },
    ]);
    expect(r.customers[0]?.issues).toEqual([
      { rowRef: "customer:2", field: "address", kind: "error", message: "This field is required" },
    ]);
  });

  it("ignores a 1, 2, 3 counter mapped as the pledge number", () => {
    const r = stage(table(FULL_HEADERS, [fullRow({ No: 1 }), fullRow({ No: 2 })]), m);
    expect(r.pledges.map((p) => p.pledgeRef)).toEqual(["row-2", "row-3"]);
    expect(r.notices.map((n) => n.kind)).toEqual(["COUNTER_IGNORED"]);
  });

  it("flags a pledge number used twice in a one-row-per-pledge file", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow()]), m);
    expect(r.pledges[1]?.issues.map((i) => i.field)).toEqual(["pledgeRef"]);
    expect(new Set(r.pledges.map((p) => p.pledgeRef)).size).toBe(2);
  });

  it("drops photo values that are not https links, with one notice", () => {
    const headers = [...FULL_HEADERS, "Photo"];
    const mm = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "pledge.itemPhoto": "Photo" });
    const r = stage(
      table(headers, [
        [...fullRow(), "IMG_1.jpg"],
        [...fullRow({ No: "A-102" }), "https://example.com/a.jpg"],
        [...fullRow({ No: "A-103" }), "IMG_3.jpg"],
      ]),
      mm,
    );
    expect(r.pledges.map((p) => p.data.itemPhoto)).toEqual([undefined, "https://example.com/a.jpg", undefined]);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({ kind: "PHOTO_DROPPED", rowNumbers: [2, 4] });
    expect(r.counts.errors).toBe(0);
  });

  it("asks about a heavy gold item on its row", () => {
    const r = stage(table(FULL_HEADERS, [fullRow({ Gross: "6000", Net: "6000" })]), m);
    expect(r.pledges[0]?.items[0]?.issues.map((i) => [i.kind, i.field])).toEqual([["question", "grossWeight"]]);
    expect(r.totalQuestions).toBe(1);
  });
});

describe("file-wide questions are asked once", () => {
  const headers = ["Name", "Address", "Date", "Amount", "Rate", "Item", "Weight", "Days (15 din)"];
  const m = mapping("ROW_PER_PLEDGE", {
    "customer.name": "Name",
    "customer.address": "Address",
    "pledge.pledgeDate": "Date",
    "pledge.loanAmount": "Amount",
    "pledge.interestRate": "Rate",
    "item.itemName": "Item",
    "item.grossWeight": "Weight",
    "pledge.durationMonths": "Days (15 din)",
  });
  const rows = [
    ["Asha", "Ward 2, Khargone", "2026-04-03", 5000, 2, "Kandora (N)", "100 gm", 2],
    ["Bina", "Ward 3, Sendhwa", "2026-04-04", 6000, 2, "kandora 1", "50 gm", 10],
    ["Chitra", "Ward 4, Khargone", "2026-04-05", 7000, 3, "सोना फेरवा जोड़ी १", "4 gm", null],
    ["Deepa", "Ward 5, Khargone", "2026-04-06", 8000, 2, "gold ring", "3 gm", 1],
  ];
  const t = table(headers, rows);

  it("lists each question once, with no row errors for the pending fields", () => {
    const r = stage(t, m);
    expect(questionIds(r)).toEqual(["REGION", "SINGLE_WEIGHT", "PURITY", "RATE_UNIT", "COMPOUNDING", "DURATION", "ITEM_SETUP"]);
    // The table is one step; its lines are the individual decisions.
    const setup = r.openQuestions.find((q) => q.id === "ITEM_SETUP");
    expect(openLines(r)).toEqual([
      { key: "kandora", text: "Kandora", rowCount: 2, needsType: true, needsMetal: true },
      { key: "फेरवा", text: "फेरवा जोड़ी", rowCount: 1, needsType: true, needsMetal: false },
    ]);
    // Every text has a line; "gold ring" was matched automatically and is no decision.
    expect(r.itemTypeLines.map((line) => [line.key, line.decided])).toEqual([
      ["kandora", null],
      ["फेरवा", null],
      ["ring", "AUTO"],
    ]);
    expect(setup?.decisions).toBe(3);
    expect(r.counts).toMatchObject({ errors: 0, rowQuestions: 0, itemTypeDecisions: 2, fileQuestions: 7, steps: 7, decisions: 9 });
    expect(r.totalQuestions).toBe(9);
    expect(r.openQuestions.find((q) => q.id === "DURATION")?.options).toEqual([
      "Periods of 15 days",
      "Days",
      "Months",
      "Do not import this column",
    ]);
    // "gold ring" needs nothing: type Ring from the catalogue, metal from the word.
    expect(r.pledges[3]?.items[0]?.data).toMatchObject({ itemType: "Ring", metalType: "GOLD", itemName: "gold ring" });
  });

  const answers = {
    region: { mode: "FROM_ADDRESS" as const },
    itemTypes: { kandora: { action: "MAP" as const, label: "anklet" }, "फेरवा": { action: "CREATE" as const, label: "फेरवा" } },
    metalByType: { kandora: "SILVER" as const },
    singleWeight: true,
    purity: { mode: "DEFAULT" as const, gold: "91.6", silver: "80" },
    rateUnit: "MONTHLY" as const,
    compounding: { allowCompounding: false, compoundingDuration: "YEARLY" as const },
    duration: "PERIODS" as const,
  };

  it("applies the answers to every row", () => {
    const r = stage(t, m, answers);
    expect(r.openQuestions).toEqual([]);
    expect(r.counts.errors).toBe(0);
    expect(r.newItemTypes).toEqual(["फेरवा"]);
    expect(r.customers.map((c) => c.data.region)).toEqual(["Khargone", "Sendhwa", "Khargone", "Khargone"]);
    expect(r.pledges.map((p) => p.data.interestRate)).toEqual(["24", "24", "36", "24"]);
    expect(r.pledges.map((p) => p.data.durationMonths)).toEqual(["1", "5", undefined, "0.5"]);
    expect(r.pledges[0]?.data).toMatchObject({ compoundingDuration: "YEARLY", allowCompounding: false });
    expect(r.pledges.map((p) => p.items[0]?.data)).toEqual([
      { itemType: "Anklet", itemName: "Kandora (N)", metalType: "SILVER", grossWeight: "100", netWeight: "100", purity: "80" },
      { itemType: "Anklet", itemName: "kandora 1", metalType: "SILVER", grossWeight: "50", netWeight: "50", purity: "80" },
      { itemType: "फेरवा", itemName: "सोना फेरवा जोड़ी १", metalType: "GOLD", grossWeight: "4", netWeight: "4", purity: "91.6" },
      { itemType: "Ring", itemName: "gold ring", metalType: "GOLD", grossWeight: "3", netWeight: "3", purity: "91.6" },
    ]);
  });

  it("duration answers: days, months, skip", () => {
    const months = (duration: "DAYS" | "MONTHS" | "SKIP") =>
      stage(t, m, { ...answers, duration }).pledges.map((p) => p.data.durationMonths);
    expect(months("DAYS")).toEqual(["0.5", "0.5", undefined, "0.5"]);
    expect(months("MONTHS")).toEqual(["2", "10", undefined, "1"]);
    expect(months("SKIP")).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("a day column with larger values is days, with no question", () => {
    const big = table(headers, [rows[0]?.slice(0, 7).concat([45]) ?? [], rows[1]?.slice(0, 7).concat([8]) ?? []]);
    const r = stage(big, m, { ...answers, duration: undefined });
    expect(questionIds(r)).toEqual([]);
    expect(r.pledges.map((p) => p.data.durationMonths)).toEqual(["1.5", "0.5"]);
  });

  it("one weight column answered No: net weight is an error to fill", () => {
    const r = stage(t, m, { ...answers, singleWeight: false });
    expect(r.pledges[0]?.items[0]?.issues).toEqual([
      { rowRef: "item:2", field: "netWeight", kind: "error", message: "This field is required" },
    ]);
    expect(r.counts.errors).toBe(4);
  });

  it("a copied weight does not repeat the error of its source", () => {
    const bad = table(headers, [["Asha", "Ward 2, Khargone", "2026-04-03", 5000, 2, "gold ring", "00", null]]);
    const r = stage(bad, m, answers);
    expect(r.pledges[0]?.items[0]?.issues.map((i) => i.field)).toEqual(["grossWeight"]);
  });

  it("purity per type: looked up by item type and metal; a missing pair joins the Item setup table", () => {
    const r = stage(t, m, {
      ...answers,
      purity: {
        mode: "TABLE",
        rows: [
          { itemType: "Anklet", metal: "SILVER", purity: "70" },
          { itemType: "Ring", metal: "GOLD", purity: "75" },
        ],
      },
    });
    expect(r.pledges.map((p) => p.items[0]?.data.purity)).toEqual(["70", "70", undefined, "75"]);
    expect(r.counts.errors).toBe(0);
    expect(questionIds(r)).toEqual(["ITEM_SETUP"]);
    expect(r.openQuestions[0]).toMatchObject({ purityRows: [{ itemType: "फेरवा", metal: "GOLD" }], decisions: 1 });
    expect(openLines(r)).toEqual([]);
  });

  it("the purity question lists the type and metal pairs it knows", () => {
    const r = stage(t, m, { ...answers, purity: undefined });
    expect(r.openQuestions.map((q) => q.id)).toEqual(["PURITY"]);
    expect(r.openQuestions[0]?.combos).toEqual([
      { itemType: "Anklet", metal: "SILVER" },
      { itemType: "फेरवा", metal: "GOLD" },
      { itemType: "Ring", metal: "GOLD" },
    ]);
  });

  it("a known type with no metal is one line that asks only for the metal", () => {
    const r = stage(table(headers, [rows[0]?.map((v, c) => (c === 5 ? "Ring" : v)) ?? []]), m, { ...answers, metalByType: {} });
    expect(openLines(r)).toEqual([{ key: "ring", text: "Ring", rowCount: 1, needsType: false, needsMetal: true }]);
    expect(r.pledges[0]?.items[0]?.data.itemType).toBe("Ring");
  });

  it("a text with more words than a type is suggested, not matched", () => {
    const r = stage(table(headers, [rows[0]?.map((v, c) => (c === 5 ? "सोना लेडीज अंगूठी १" : v)) ?? []]), m, answers);
    expect(openLines(r)).toEqual([{ key: "लेडीज ring", text: "लेडीज अंगूठी", rowCount: 1, needsType: true, needsMetal: false }]);
    expect(r.itemTypeLines[0]?.suggestedType).toBe("Ring");
  });

  it("tola weights are one question for the file", () => {
    const tola = table(headers, [
      rows[0]?.map((v, c) => (c === 6 ? "2 tola" : v)) ?? [],
      rows[1]?.map((v, c) => (c === 6 ? "१.५ तोला" : v)) ?? [],
    ]);
    const open = stage(tola, m, answers);
    expect(questionIds(open)).toEqual(["TOLA"]);
    expect(open.openQuestions[0]).toMatchObject({ rowCount: 2, decisions: 1 });
    expect(open.openQuestions[0]?.message).toBe("2 weights are written in tola. How many grams is one tola in this file?");
    expect(open.counts).toMatchObject({ errors: 0, rowQuestions: 0 });
    const converted = stage(tola, m, { ...answers, tola: { mode: "CONVERT", gramsPerTola: "11.664" } });
    expect(converted.pledges.map((p) => p.items[0]?.data.grossWeight)).toEqual(["23.328", "17.496"]);
    expect(converted.pledges.map((p) => p.items[0]?.data.netWeight)).toEqual(["23.328", "17.496"]);
    expect(converted.counts).toMatchObject({ errors: 0, steps: 0 });
    const manual = stage(tola, m, { ...answers, tola: { mode: "MANUAL" } });
    expect(manual.pledges.map((p) => p.items[0]?.issues.map((i) => i.field))).toEqual([["grossWeight"], ["grossWeight"]]);
  });

  it("several items in one cell: one item, one notice, no item-type question", () => {
    const multi = table(headers, [
      ["Asha", "Ward 2, Khargone", "2026-04-03", 5000, 2, "चांदी पायल, कड़ा", "100 gm", null],
      ["Bina", "Ward 3, Sendhwa", "2026-04-04", 6000, 2, "सोना चैन और अंगूठी", "5 gm", null],
    ]);
    const r = stage(multi, m, answers);
    expect(r.counts).toMatchObject({ pledges: 2, items: 2, itemTypeDecisions: 0, fileQuestions: 0 });
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({ kind: "SEVERAL_ITEMS", rowNumbers: [2, 3] });
    expect(r.pledges.map((p) => p.items[0]?.issues)).toEqual([
      [{ rowRef: "item:2", field: "itemType", kind: "error", message: "Choose the item type" }],
      [{ rowRef: "item:3", field: "itemType", kind: "error", message: "Choose the item type" }],
    ]);
    expect(r.pledges.map((p) => p.items[0]?.data.metalType)).toEqual(["SILVER", "GOLD"]);
  });

  it("no rate column: asked once, then the answer is used", () => {
    const noRate = mapping("ROW_PER_PLEDGE", { ...Object.fromEntries(Object.entries(m.fields).map(([k, v]) => [k, v.column])), "pledge.interestRate": null });
    expect(questionIds(stage(t, noRate, answers))).toEqual(["MISSING_RATE"]);
    expect(stage(t, noRate, { ...answers, interestRate: "18" }).pledges.map((p) => p.data.interestRate)).toEqual(["18", "18", "18", "18"]);
  });

  it("ambiguous dates are one question per column, not one per row", () => {
    const dated = table(headers, rows.map((row, i) => row.map((v, c) => (c === 2 ? `0${i + 1}/05/2026` : v))));
    const r = stage(dated, m, answers);
    expect(questionIds(r)).toEqual(["DATE_ORDER:pledgeDate"]);
    expect(r.counts).toMatchObject({ errors: 0, rowQuestions: 0 });
    const done = stage(dated, m, { ...answers, dateOrder: { pledgeDate: "DMY" } });
    expect(done.pledges.map((p) => p.data.pledgeDate)).toEqual(["2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04"]);
  });
});

describe("customers", () => {
  const headers = ["Name", "Town", "Address", "Mobile"];
  const m = mapping("CUSTOMERS_ONLY", {
    "customer.name": "Name",
    "customer.region": "Town",
    "customer.address": "Address",
    "customer.mobile": "Mobile",
  });

  it("customers-only: customers staged with no pledges; same name + same region is one customer", () => {
    const r = stage(
      table(headers, [
        ["Meena Bhatt", "Nepanagar ", "Main Road", "9876543210"],
        [" meena  bhatt", "nepanagar", "Main Road", null],
        ["Anil Joshi", "Dewas", "Station Road", null],
      ]),
      m,
    );
    expect(r.counts).toMatchObject({ customers: 2, pledges: 0, items: 0, errors: 0 });
    expect(r.totalQuestions).toBe(0);
    expect(r.customers[0]).toMatchObject({
      rowRef: "customer:2",
      customerRef: "meena bhatt",
      rowNumbers: [2, 3],
      data: { customerRef: "meena bhatt", name: "Meena Bhatt", region: "Nepanagar", address: "Main Road", mobile: "9876543210" },
    });
  });

  const twoRegions = table(headers, [
    ["Meena Bhatt", "Nepanagar", "Main Road", null],
    ["Meena Bhatt", "Dewas", "Main Road", null],
  ]);

  it("same name, different region: one line of the duplicate-people table, separate until answered", () => {
    const r = stage(twoRegions, m);
    expect(r.counts.customers).toBe(2);
    expect(r.customers.map((c) => c.customerRef)).toEqual(["meena bhatt", "meena bhatt #2"]);
    expect(r.customers.flatMap((c) => c.issues)).toEqual([]);
    const subject = samePersonRegionSubject(2);
    expect(questionIds(r)).toEqual(["DUPLICATE_PEOPLE"]);
    expect(r.openQuestions[0]?.peopleRows).toEqual([
      { subject, name: "Meena Bhatt", differs: "region", values: ["Nepanagar", "Dewas"], rowCount: 2 },
    ]);
    expect(r.counts).toMatchObject({ steps: 1, decisions: 1 });
    expect(stage(twoRegions, m, { samePerson: { [subject]: true } }).counts).toMatchObject({ customers: 1, steps: 0 });
    expect(stage(twoRegions, m, { samePerson: { [subject]: false } }).counts).toMatchObject({ customers: 2, steps: 0 });
  });

  it("same name and region, different address: one line, one customer until answered", () => {
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", null],
      ["Meena Bhatt", "Dewas", "Station Road", null],
      ["Anil Joshi", "Dewas", "Main Road", "9876543210"],
      ["Anil Joshi", "Dewas", "Main Road", "9876543211"],
    ]);
    const r = stage(t, m);
    expect(r.counts).toMatchObject({ customers: 2, steps: 1, decisions: 2, rowQuestions: 0 });
    expect(r.customers[0]?.data.address).toBe("Main Road");
    expect(r.openQuestions[0]?.peopleRows?.map((row) => [row.differs, row.values])).toEqual([
      ["address", ["Main Road", "Station Road"]],
      ["mobile", ["9876543210", "9876543211"]],
    ]);
    const meena = samePersonAddressSubject(2);
    const anil = samePersonAddressSubject(4);
    expect(stage(t, m, { samePerson: { [meena]: true, [anil]: true } }).counts).toMatchObject({ customers: 2, steps: 0 });
    expect(stage(t, m, { samePerson: { [meena]: false, [anil]: false } }).counts).toMatchObject({ customers: 4, steps: 0 });
    expect(stage(t, m, { samePerson: { [meena]: false } }).counts).toMatchObject({ customers: 3, steps: 1, decisions: 1 });
  });

  describe("names that match existing customers", () => {
    const existing = {
      existingCustomers: [
        { id: "cust-1", nameKey: "meena bhatt", region: "Indore" },
        { id: "cust-2", nameKey: "meena bhatt", region: "Dewas" },
        { id: "cust-3", nameKey: "anil joshi", region: "Dewas" },
        { id: "cust-4", nameKey: "nobody in the file", region: "Dewas" },
      ],
    };
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", null],
      [" meena bhatt", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", "Station Road", null],
      ["Usha Gupta", "Dewas", "Main Road", null],
    ]);

    it("are lines of the duplicate-people table (link or new), never guessed, even for the same region", () => {
      const r = stage(t, m, {}, existing);
      expect(questionIds(r)).toEqual(["DUPLICATE_PEOPLE"]);
      expect(r.openQuestions[0]?.peopleRows).toEqual([
        {
          subject: "customer:2",
          name: "Meena Bhatt",
          differs: "existing",
          values: ["Indore", "Dewas"],
          existing: [
            { customerId: "cust-1", region: "Indore" },
            { customerId: "cust-2", region: "Dewas" },
          ],
          rowCount: 2,
        },
        {
          subject: "customer:4",
          name: "Anil Joshi",
          differs: "existing",
          values: ["Dewas"],
          existing: [{ customerId: "cust-3", region: "Dewas" }],
          rowCount: 1,
        },
      ]);
      expect(r.counts).toMatchObject({ customers: 3, customersLinked: 0, steps: 1, decisions: 2, rowQuestions: 0, errors: 0 });
      expect(r.customers.flatMap((c) => c.issues)).toEqual([]);
      expect(r.customers.every((c) => c.link === null)).toBe(true);
    });

    it("link, new, and an id that is not one of the matches", () => {
      const linked = stage(t, m, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust-2" }, "customer:4": { action: "CREATE" } } }, existing);
      expect(linked.customers.map((c) => c.link)).toEqual([{ customerId: "cust-2" }, null, null]);
      expect(linked.counts).toMatchObject({ customers: 3, customersLinked: 1, steps: 0, decisions: 0 });
      // Another shop's customer id, or any id that is not a match for this name, is not accepted.
      const wrong = stage(t, m, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust-3" } } }, existing);
      expect(wrong.customers[0]?.link).toBeNull();
      expect(wrong.openQuestions[0]?.peopleRows?.map((row) => row.subject)).toEqual(["customer:2", "customer:4"]);
    });

    it("a linked customer is not validated: the existing record is not changed", () => {
      // The second row keeps the Town and Address columns non-empty (an empty column is a file-wide question).
      const sparse = table(headers, [["Meena Bhatt", null, null, null], ["Usha Gupta", "Dewas", "Main Road", null]]);
      const open = stage(sparse, m, { existingCustomers: { "customer:2": { action: "CREATE" } } }, existing);
      expect(open.customers[0]?.issues.map((i) => i.field)).toEqual(["region", "address"]);
      const linked = stage(sparse, m, { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust-1" } } }, existing);
      expect(linked.customers[0]?.issues).toEqual([]);
    });

    it("sits beside a same-person line for the same name", () => {
      const both = table(headers, [
        ["Meena Bhatt", "Dewas", "Main Road", null],
        ["Meena Bhatt", "Nepanagar", "Main Road", null],
      ]);
      const r = stage(both, m, {}, existing);
      expect(r.openQuestions[0]?.peopleRows?.map((row) => [row.differs, row.subject])).toEqual([
        ["region", samePersonRegionSubject(2)],
        ["existing", "customer:2"],
        ["existing", "customer:3"],
      ]);
      expect(r.counts).toMatchObject({ steps: 1, decisions: 3 });
      const merged = stage(both, m, { samePerson: { [samePersonRegionSubject(2)]: true } }, existing);
      expect(merged.openQuestions[0]?.peopleRows?.map((row) => [row.differs, row.subject, row.rowCount])).toEqual([["existing", "customer:2", 2]]);
    });

    it("pledges of a linked customer keep its customerRef", () => {
      const r = stage(
        table(FULL_HEADERS, [fullRow({ Name: "Meena Bhatt" })]),
        mapping("ROW_PER_PLEDGE", FULL_MAPPING),
        { existingCustomers: { "customer:2": { action: "LINK", customerId: "cust-1" } } },
        existing,
      );
      expect(r.customers[0]?.link).toEqual({ customerId: "cust-1" });
      expect(r.pledges[0]?.customerRef).toBe("meena bhatt");
      expect(r.counts).toMatchObject({ customersLinked: 1, pledges: 1, errors: 0, steps: 0 });
    });
  });

  it("a blank or lost name gets its own customer with an error", () => {
    const r = stage(
      table(headers, [
        [null, "Dewas", "Main Road", null],
        ["?????", "Dewas", "Main Road", null],
        [null, "Dewas", "Main Road", null],
      ]),
      m,
    );
    expect(r.customers.map((c) => c.customerRef)).toEqual(["row-2", "row-3", "row-4"]);
    expect(r.customers.map((c) => c.issues.map((i) => i.field))).toEqual([["name"], ["name"], ["name"]]);
  });

  it("no region and no address column: two questions, then the answers fill every customer", () => {
    const bare = mapping("CUSTOMERS_ONLY", { "customer.name": "Name" });
    const t = table(headers, [["Meena Bhatt", null, null, null], ["Anil Joshi", null, null, null]]);
    const r = stage(t, bare);
    expect(questionIds(r)).toEqual(["REGION", "ADDRESS"]);
    expect(r.openQuestions[0]?.options).toEqual(["One region for all customers"]);
    expect(r.counts.errors).toBe(0);
    const done = stage(t, bare, { region: { mode: "ONE", value: "Nepanagar" }, address: { mode: "USE_REGION" } });
    expect(done.customers.map((c) => [c.data.region, c.data.address])).toEqual([
      ["Nepanagar", "Nepanagar"],
      ["Nepanagar", "Nepanagar"],
    ]);
    expect(done.counts).toMatchObject({ errors: 0, fileQuestions: 0 });
  });

  it("a same-person answer given before the region answer still applies after it", () => {
    const noRegion = mapping("CUSTOMERS_ONLY", { "customer.name": "Name", "customer.address": "Address" });
    const t = table(headers, [
      ["Meena Bhatt", null, "Main Road", null],
      ["Meena Bhatt", null, "Station Road", null],
    ]);
    const open = stage(t, noRegion);
    const line = open.openQuestions.find((q) => q.id === "DUPLICATE_PEOPLE")?.peopleRows?.[0];
    expect(line?.differs).toBe("address");
    const answered = stage(t, noRegion, {
      region: { mode: "ONE", value: "Dewas" },
      samePerson: { [line?.subject ?? ""]: false },
    });
    expect(answered.counts).toMatchObject({ customers: 2, steps: 0 });
  });

  it("invalid mobiles: one question for the file; yes clears them, no keeps row errors", () => {
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", "63XXX XX66"],
      ["Anil Joshi", "Dewas", "Main Road", "12345"],
      ["Usha Gupta", "Dewas", "Main Road", "98765 43210"],
    ]);
    const open = stage(t, m);
    expect(questionIds(open)).toEqual(["INVALID_MOBILES"]);
    expect(open.openQuestions[0]).toMatchObject({
      message: "2 mobile numbers aren't valid. Import those customers without a mobile?",
      rowCount: 2,
      decisions: 1,
    });
    expect(open.counts.errors).toBe(0);
    const yes = stage(t, m, { invalidMobiles: true });
    expect(yes.customers.map((c) => c.data.mobile)).toEqual([undefined, undefined, "9876543210"]);
    expect(yes.customers[0]?.raw.mobile).toBe("63XXX XX66"); // the original stays in raw
    expect(yes.counts).toMatchObject({ errors: 0, steps: 0 });
    const no = stage(t, m, { invalidMobiles: false });
    expect(no.customers.map((c) => c.issues.map((i) => [i.kind, i.field]))).toEqual([[["error", "mobile"]], [["error", "mobile"]], []]);
    expect(no.counts.steps).toBe(0);
  });
});

describe("one row per item", () => {
  const headers = ["No", "Name", "Town", "Address", "Date", "Amount", "Rate", "Compounding", "Item", "Metal", "Gross", "Net", "Purity"];

  it("groups rows by the pledge number; blank rows continue the pledge above", () => {
    const m = mapping("ROW_PER_ITEM", FULL_MAPPING);
    const r = stage(
      table(headers, [
        fullRow(),
        fullRow({ Item: "Chain" }),
        fullRow({ No: null, Name: null, Date: null, Amount: null, Item: "Pendant" }),
        fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
      ]),
      m,
    );
    expect(r.counts).toMatchObject({ customers: 2, pledges: 2, items: 4, errors: 0 });
    expect(r.pledges[0]).toMatchObject({ pledgeRef: "A-101", rowNumbers: [2, 3, 4] });
    expect(r.pledges[0]?.items.map((i) => i.data.itemType)).toEqual(["Ring", "Chain", "Pendant"]);
  });

  it("rows of one pledge with different amounts are an error", () => {
    const r = stage(table(headers, [fullRow(), fullRow({ Amount: "9000" })]), mapping("ROW_PER_ITEM", FULL_MAPPING));
    expect(r.pledges[0]?.issues.map((i) => i.field)).toEqual(["loanAmount"]);
  });

  it("without a pledge number: asks once whether to group by customer + date + amount", () => {
    const m = mapping("ROW_PER_ITEM", { ...FULL_MAPPING, "pledge.pledgeRef": null });
    const t = table(headers, [
      fullRow(),
      fullRow({ Item: "Chain" }),
      fullRow({ Item: "Pendant", Amount: "7000" }),
      fullRow({ Name: "Lata Kushwaha" }),
    ]);
    const open = stage(t, m);
    expect(questionIds(open)).toEqual(["GROUP_ITEMS"]);
    expect(open.counts.pledges).toBe(4);
    const grouped = stage(t, m, { groupItemRows: true });
    expect(grouped.openQuestions).toEqual([]);
    expect(grouped.pledges.map((p) => p.rowNumbers)).toEqual([[2, 3], [4], [5]]);
    expect(stage(t, m, { groupItemRows: false }).counts.pledges).toBe(4);
  });
});

describe("layout", () => {
  it("UNSURE: asks, stages customers only, then follows the answer", () => {
    const m = mapping("UNSURE", FULL_MAPPING);
    const t = table(FULL_HEADERS, [fullRow()]);
    const r = stage(t, m);
    expect(questionIds(r)).toEqual(["LAYOUT"]);
    expect(r.counts).toMatchObject({ customers: 1, pledges: 0 });
    expect(stage(t, m, { layout: "ROW_PER_PLEDGE" }).counts).toMatchObject({ customers: 1, pledges: 1, fileQuestions: 0 });
  });
});
