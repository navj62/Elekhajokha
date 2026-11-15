// Regressions from the Phase 3 review: each test is the reviewer's example.

import { describe, expect, it } from "vitest";
import type { CellValue } from "../../../lib/import/parse";
import { samePersonAddressSubject, samePersonRegionSubject } from "../../../lib/import/stage";
import { FULL_HEADERS, FULL_MAPPING, fullRow, mapping, stage, table } from "./helpers";

const headers = ["Name", "Town", "Address", "Mobile"];
const customersOnly = mapping("CUSTOMERS_ONLY", {
  "customer.name": "Name",
  "customer.region": "Town",
  "customer.address": "Address",
  "customer.mobile": "Mobile",
});

describe("bug 1: customer answers are keyed by the group's first sheet row", () => {
  const t = table(headers, [
    ["Meena Bhatt", "Dewas", "Main Road", null],
    ["Meena Bhatt", "Dewas", "Station Road", null],
    ["Meena Bhatt", "Indore", "MG Road", null],
  ]);
  const context = { existingCustomers: [{ id: "cust-indore", nameKey: "meena bhatt", region: "Indore" }] };
  const base = {
    samePerson: { [samePersonRegionSubject(2)]: false },
    existingCustomers: {
      "customer:2": { action: "CREATE" as const },
      "customer:4": { action: "LINK" as const, customerId: "cust-indore" },
    },
  };

  it("the link stays on the Indore row when a later answer splits the Dewas rows", () => {
    const before = stage(t, customersOnly, base, context);
    expect(before.customers.map((c) => [c.rowNumbers, c.link])).toEqual([
      [[2, 3], null],
      [[4], { customerId: "cust-indore" }],
    ]);

    const after = stage(
      t,
      customersOnly,
      { ...base, samePerson: { ...base.samePerson, [samePersonAddressSubject(2)]: false } },
      context,
    );
    expect(after.customers.map((c) => [c.rowNumbers, c.data.region, c.link])).toEqual([
      [[2], "Dewas", null],
      [[3], "Dewas", null],
      [[4], "Indore", { customerId: "cust-indore" }],
    ]);
    // Only the new group (anchored on row 3) is asked; the answered ones are not asked again.
    const lines = after.openQuestions.find((q) => q.id === "DUPLICATE_PEOPLE")?.peopleRows ?? [];
    expect(lines.map((row) => [row.differs, row.subject])).toEqual([["existing", "customer:3"]]);
  });
});

describe("bug 4: same-person answers do not depend on the region answer", () => {
  const noRegion = mapping("CUSTOMERS_ONLY", { "customer.name": "Name", "customer.address": "Address" });
  const regionAnswers = {
    ONE: { mode: "ONE" as const, value: "Dewas" },
    FROM_ADDRESS: { mode: "FROM_ADDRESS" as const },
    FULL_ADDRESS: { mode: "FULL_ADDRESS" as const },
  };
  const files = {
    "same last part": table(headers, [
      ["Meena Bhatt", null, "Main Road, Dewas", null],
      ["Meena Bhatt", null, "Station Road, Dewas", null],
    ]),
    "different last part": table(headers, [
      ["Meena Bhatt", null, "Main Road, Dewas", null],
      ["Meena Bhatt", null, "MG Road, Indore", null],
    ]),
  };

  for (const [fileName, t] of Object.entries(files)) {
    for (const [mode, region] of Object.entries(regionAnswers)) {
      it(`${fileName}, region ${mode}: an answer given before the region answer still applies`, () => {
        const open = stage(t, noRegion);
        const lines = open.openQuestions.find((q) => q.id === "DUPLICATE_PEOPLE")?.peopleRows ?? [];
        expect(lines).toHaveLength(1);
        const subject = lines[0]?.subject ?? "";

        const different = stage(t, noRegion, { region, samePerson: { [subject]: false } });
        expect(different.counts).toMatchObject({ customers: 2, steps: 0 });
        const same = stage(t, noRegion, { region, samePerson: { [subject]: true } });
        expect(same.counts).toMatchObject({ customers: 1, steps: 0 });
      });
    }
  }
});

describe("bug 5: on 'different people', a row with a blank differing value joins the earliest sub-group", () => {
  it("a blank mobile does not make its own customer", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", "9876543210"],
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", "Main Road", "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(r.customers.map((c) => [c.rowNumbers, c.data.mobile])).toEqual([
      [[2, 3], "9876543210"],
      [[4], "9876543211"],
    ]);
    expect(r.counts).toMatchObject({ customers: 2, steps: 0 });
  });

  it("a blank row before the first value joins the earliest sub-group", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", "Main Road", "9876543210"],
      ["Anil Joshi", "Dewas", "Main Road", "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2, 3], [4]]);
  });

  it("address and mobile both differ: a row blank in one joins the earliest sub-group that agrees on the other", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", "9876543210"],
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", "Station Road", "9876543211"],
      ["Anil Joshi", "Dewas", null, "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([
      [2, 3],
      [4, 5],
    ]);
  });

  it("a blank region does not make its own customer", () => {
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", null],
      ["Meena Bhatt", null, "Main Road", null],
      ["Meena Bhatt", "Indore", "MG Road", null],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonRegionSubject(2)]: false } });
    expect(r.customers.map((c) => [c.rowNumbers, c.data.region])).toEqual([
      [[2, 3], "Dewas"],
      [[4], "Indore"],
    ]);
  });
});

describe("bug 7: a linked customer drops its row issues and carries one notice", () => {
  it("an unusable mobile on a linked customer is not an error", () => {
    const t = table(headers, [["Meena Bhatt", "Dewas", "Main Road", "12345"]]);
    const context = { existingCustomers: [{ id: "c1", nameKey: "meena bhatt", region: "Dewas" }] };
    const r = stage(
      t,
      customersOnly,
      { invalidMobiles: false, existingCustomers: { "customer:2": { action: "LINK", customerId: "c1" } } },
      context,
    );
    expect(r.customers[0]?.link).toEqual({ customerId: "c1" });
    expect(r.customers[0]?.issues).toEqual([]);
    expect(r.customers[0]?.notice).toBe("Linked to an existing customer; this file's customer details are ignored.");
    expect(r.counts.errors).toBe(0);

    // Not linked: the error stays and there is no notice.
    const created = stage(t, customersOnly, { invalidMobiles: false, existingCustomers: { "customer:2": { action: "CREATE" } } }, context);
    expect(created.customers[0]?.issues.map((i) => i.field)).toEqual(["mobile"]);
    expect(created.customers[0]?.notice).toBeUndefined();
  });
});

const perItem = mapping("ROW_PER_ITEM", FULL_MAPPING);
const perItemNoRef = mapping("ROW_PER_ITEM", { ...FULL_MAPPING, "pledge.pledgeRef": null });
const blankPledge = { No: null, Name: null, Date: null, Amount: null };
const pledgeShape = (r: ReturnType<typeof stage>) =>
  r.pledges.map((p) => [p.rowNumbers, p.customerRef, p.items.map((i) => i.data.itemType)]);

describe("bug 2: a continuation row joins the pledge of the row directly above it", () => {
  const rows = [
    fullRow({ No: "A-101" }),
    fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
    fullRow({ No: "A-101", Item: "Chain" }),
    fullRow({ ...blankPledge, Item: "Pendant" }),
  ];

  it("with a pledge number", () => {
    const r = stage(table(FULL_HEADERS, rows), perItem);
    expect(pledgeShape(r)).toEqual([
      [[2, 4, 5], "ramesh barde", ["Ring", "Chain", "Pendant"]],
      [[3], "lata kushwaha", ["Ring"]],
    ]);
    expect(r.counts.errors).toBe(0);
  });

  it("grouped by customer + date + amount", () => {
    const r = stage(table(FULL_HEADERS, rows), perItemNoRef, { groupItemRows: true });
    expect(pledgeShape(r)).toEqual([
      [[2, 4, 5], "ramesh barde", ["Ring", "Chain", "Pendant"]],
      [[3], "lata kushwaha", ["Ring"]],
    ]);
  });
});

describe("bug 3: in ROW_PER_ITEM a pledge number reused by another customer is an error", () => {
  it("the later row gets its own pledge with the error", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ No: "A-101" }),
        fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
        fullRow({ No: "A-101", Name: "Suresh Patel", Item: "Chain" }),
        fullRow({ No: "A-101", Name: "Suresh Patel", Item: "Pendant" }),
      ]),
      perItem,
    );
    expect(pledgeShape(r)).toEqual([
      [[2], "ramesh barde", ["Ring"]],
      [[3], "lata kushwaha", ["Ring"]],
      [[4, 5], "suresh patel", ["Chain", "Pendant"]],
    ]);
    expect(r.pledges.map((p) => p.issues.map((i) => [i.field, i.message]))).toEqual([
      [],
      [],
      [["pledgeRef", "Pledge number A-101 is used by two customers"]],
    ]);
    expect(r.pledges[2]?.pledgeRef).toBe("A-101 (row 4)");
  });

  it("the same customer on a later row still joins the pledge", () => {
    const r = stage(
      table(FULL_HEADERS, [fullRow({ No: "A-101" }), fullRow({ No: "A-102", Name: "Lata Kushwaha" }), fullRow({ No: "A-101", Item: "Chain" })]),
      perItem,
    );
    expect(pledgeShape(r)).toEqual([
      [[2, 4], "ramesh barde", ["Ring", "Chain"]],
      [[3], "lata kushwaha", ["Ring"]],
    ]);
    expect(r.counts.errors).toBe(0);
  });
});

describe("bug 6: a row that joins a pledge by number with blank customer fields is a continuation", () => {
  const blankCustomer = { Name: null, Town: null, Address: null };

  it("directly below its pledge: no customer is staged for it", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ ...blankCustomer, Item: "Chain" })]), perItem);
    expect(pledgeShape(r)).toEqual([[[2, 3], "ramesh barde", ["Ring", "Chain"]]]);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2]]);
    expect(r.counts.errors).toBe(0);
  });

  it("further down: it still joins by number", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ No: "A-101" }),
        fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
        fullRow({ No: "A-101", ...blankCustomer, Item: "Chain" }),
      ]),
      perItem,
    );
    expect(pledgeShape(r)).toEqual([
      [[2, 4], "ramesh barde", ["Ring", "Chain"]],
      [[3], "lata kushwaha", ["Ring"]],
    ]);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2], [3]]);
    expect(r.counts.errors).toBe(0);
  });

  it("a blank-name row with other customer details is still its own customer", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ Name: null, Item: "Chain" })]), perItem);
    expect(r.customers.map((c) => [c.rowNumbers, c.issues.map((i) => i.field)])).toEqual([
      [[2], []],
      [[3], ["name"]],
    ]);
  });
});

describe("bug 8: grouping compares normalized amounts and dates, not raw text", () => {
  it("one amount written three ways is one pledge with no error", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ Amount: "5000" }),
        fullRow({ Amount: "5,000", Item: "Chain" }),
        fullRow({ Amount: "5000.00", Item: "Pendant" }),
      ]),
      perItemNoRef,
      { groupItemRows: true },
    );
    expect(r.pledges.map((p) => [p.rowNumbers, p.issues])).toEqual([[[2, 3, 4], []]]);
  });

  it("one date written three ways is one pledge with no error", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ Date: "03/04/2026" }),
        fullRow({ Date: "3/4/2026", Item: "Chain" }),
        fullRow({ Date: "03-04-2026", Item: "Pendant" }),
      ]),
      perItemNoRef,
      { groupItemRows: true, dateOrder: { pledgeDate: "DMY" } },
    );
    expect(r.pledges.map((p) => [p.rowNumbers, p.data.pledgeDate, p.issues])).toEqual([[[2, 3, 4], "2026-04-03", []]]);
  });

  it("rows of one pledge number: the same amount written differently is not a contradiction", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ Amount: "5,000.00", Item: "Chain" })]), perItem);
    expect(r.pledges.map((p) => [p.rowNumbers, p.issues])).toEqual([[[2, 3], []]]);
  });

  it("a real difference is still a contradiction", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ Amount: "5,001", Item: "Chain" })]), perItem);
    expect(r.pledges[0]?.issues.map((i) => i.field)).toEqual(["loanAmount"]);
  });
});

describe("bug 9: new item type names are de-duplicated case-insensitively", () => {
  const perPledge = mapping("ROW_PER_PLEDGE", FULL_MAPPING);

  it("Jhumka and jhumka are one new type, labelled as first written", () => {
    const t = table(FULL_HEADERS, [fullRow({ No: "1x", Item: "Tops" }), fullRow({ No: "2x", Item: "Kada" })]);
    const r = stage(t, perPledge, {
      itemTypes: { tops: { action: "CREATE", label: "Jhumka" }, kada: { action: "CREATE", label: "jhumka" } },
    });
    expect(r.newItemTypes).toEqual(["Jhumka"]);
    expect(r.pledges.map((p) => p.items[0]?.data.itemType)).toEqual(["Jhumka", "Jhumka"]);
  });

  it("spacing and Unicode form do not make a second type", () => {
    const decomposed = "कड़ा".normalize("NFD");
    const t = table(FULL_HEADERS, [
      fullRow({ No: "1x", Item: "Tops" }),
      fullRow({ No: "2x", Item: "Hasli" }),
      fullRow({ No: "3x", Item: "Mangalsutra" }),
    ]);
    const r = stage(t, perPledge, {
      itemTypes: {
        tops: { action: "CREATE", label: "कड़ा Set" },
        hasli: { action: "CREATE", label: `  ${decomposed}   set ` },
        mangalsutra: { action: "CREATE", label: "Mangalsutra" },
      },
    });
    expect(r.newItemTypes).toEqual(["कड़ा Set", "Mangalsutra"]);
    // Stored trimmed, NFC and with single spaces.
    const spaced = stage(table(FULL_HEADERS, [fullRow({ No: "1x", Item: "Tops" })]), perPledge, {
      itemTypes: { tops: { action: "CREATE", label: `  ${decomposed}   Set ` } },
    });
    expect(spaced.newItemTypes).toEqual(["कड़ा Set"]);
    expect(r.pledges.map((p) => p.items[0]?.data.itemType)).toEqual(["कड़ा Set", "कड़ा Set", "Mangalsutra"]);
  });
});

describe("bug 10: a mapped column that is entirely empty counts as not mapped", () => {
  const perPledge = mapping("ROW_PER_PLEDGE", FULL_MAPPING);
  const emptyColumn = (header: string, rows = 2) =>
    table(FULL_HEADERS, Array.from({ length: rows }, (_, i) => fullRow({ No: `A-${i}`, [header]: null })));
  const ids = (r: ReturnType<typeof stage>) => r.openQuestions.map((q) => q.id);

  it("compounding: asked once, then the answer fills every pledge (the reviewer's example)", () => {
    const t = emptyColumn("Compounding");
    expect(ids(stage(t, perPledge))).toEqual(["COMPOUNDING"]);
    const r = stage(t, perPledge, { compounding: { allowCompounding: true, compoundingDuration: "YEARLY" } });
    expect(r.openQuestions).toEqual([]);
    expect(r.counts.errors).toBe(0);
    expect(r.pledges.map((p) => [p.data.compoundingDuration, p.data.allowCompounding])).toEqual([
      ["YEARLY", true],
      ["YEARLY", true],
    ]);
  });

  it("allow-compounding: an empty column takes the compounding answer", () => {
    const headers = [...FULL_HEADERS, "Compound?"];
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "pledge.compoundingDuration": null, "pledge.allowCompounding": "Compound?" });
    const t = table(headers, [[...fullRow(), null]]);
    const r = stage(t, m, { compounding: { allowCompounding: false, compoundingDuration: "MONTHLY" } });
    expect(r.pledges[0]?.data).toMatchObject({ allowCompounding: false, compoundingDuration: "MONTHLY" });
  });

  it("rate: asked once", () => {
    expect(ids(stage(emptyColumn("Rate"), perPledge))).toEqual(["MISSING_RATE"]);
  });

  it("region and address: asked once each, no row errors", () => {
    const region = stage(emptyColumn("Town"), perPledge);
    expect(ids(region)).toEqual(["REGION"]);
    expect(region.counts.errors).toBe(0);
    const address = stage(emptyColumn("Address"), perPledge);
    expect(ids(address)).toEqual(["ADDRESS"]);
    expect(address.counts.errors).toBe(0);
  });

  it("purity: asked once, no row errors", () => {
    const r = stage(emptyColumn("Purity"), perPledge);
    expect(ids(r)).toEqual(["PURITY"]);
    expect(r.counts.errors).toBe(0);
  });

  it("gross weight: the net weight column is the one weight column", () => {
    const t = emptyColumn("Gross");
    expect(ids(stage(t, perPledge))).toEqual(["SINGLE_WEIGHT"]);
    const r = stage(t, perPledge, { singleWeight: true });
    expect(r.pledges.map((p) => [p.items[0]?.data.grossWeight, p.items[0]?.data.netWeight])).toEqual([
      ["3.5", "3.5"],
      ["3.5", "3.5"],
    ]);
    expect(r.counts.errors).toBe(0);
  });

  it("pledge number in one-row-per-item: the grouping question is asked", () => {
    const t = emptyColumn("No");
    expect(ids(stage(t, mapping("ROW_PER_ITEM", FULL_MAPPING)))).toEqual(["GROUP_ITEMS"]);
  });

  it("item type: an empty type column lets the item name column feed both", () => {
    const headers = [...FULL_HEADERS, "Description"];
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.itemName": "Description" });
    const t = table(headers, [[...fullRow({ Item: null }), "Ring"]]);
    const r = stage(t, m);
    expect(r.pledges[0]?.items[0]?.data).toMatchObject({ itemType: "Ring", itemName: "Ring" });
    expect(r.counts.errors).toBe(0);
  });

  it("metal and duration: no change (an empty cell already falls back per row)", () => {
    const metal = stage(table(FULL_HEADERS, [fullRow({ Metal: null, Item: "Gold Ring" })]), perPledge);
    expect(metal.pledges[0]?.items[0]?.data.metalType).toBe("GOLD");
    expect(metal.openQuestions).toEqual([]);
    const headers = [...FULL_HEADERS, "Days"];
    const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "pledge.durationMonths": "Days" });
    const duration = stage(table(headers, [[...fullRow(), null]]), m);
    expect(duration.openQuestions).toEqual([]);
    expect(duration.pledges[0]?.data.durationMonths).toBeUndefined();
  });

  it("a column with at least one value is still mapped", () => {
    const t = table(FULL_HEADERS, [fullRow({ No: "A-1", Compounding: null }), fullRow({ No: "A-2" })]);
    const r = stage(t, perPledge);
    expect(ids(r)).toEqual([]);
    expect(r.pledges[1]?.data.compoundingDuration).toBe("YEARLY");
  });
});

describe("bug B: on 'different people', a sub-group fills in its values and never takes a different one", () => {
  const rowsOf = (r: ReturnType<typeof stage>) => r.customers.map((c) => [c.rowNumbers, c.data.address, c.data.mobile]);

  it("the reviewer's example: …211 does not join the group that already has …210", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", null, "9876543210"],
      ["Anil Joshi", "Dewas", "Station Road", null],
      ["Anil Joshi", "Dewas", null, "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(rowsOf(r)).toEqual([
      [[2, 3], "Main Road", "9876543210"],
      [[4, 5], "Station Road", "9876543211"],
    ]);
  });

  it("a blank-valued row fills the group in even when it comes before the row that completes it", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", null, "9876543210"],
      ["Anil Joshi", "Dewas", null, "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(rowsOf(r)).toEqual([
      [[2, 3], "Main Road", "9876543210"],
      [[4], undefined, "9876543211"],
    ]);
  });

  it("a row never joins a group that holds a different value, and the group it joins gets filled in", () => {
    const t = table(headers, [
      ["Anil Joshi", "Dewas", "Main Road", null],
      ["Anil Joshi", "Dewas", "Station Road", "9876543210"],
      ["Anil Joshi", "Dewas", null, "9876543211"],
    ]);
    const r = stage(t, customersOnly, { samePerson: { [samePersonAddressSubject(2)]: false } });
    expect(rowsOf(r)).toEqual([
      [[2, 4], "Main Road", "9876543211"],
      [[3], "Station Road", "9876543210"],
    ]);
  });
});

describe("mobile question: invalid mobiles of linked customers are not counted", () => {
  const context = { existingCustomers: [{ id: "c1", nameKey: "meena bhatt", region: "Dewas" }] };
  const link = { existingCustomers: { "customer:2": { action: "LINK" as const, customerId: "c1" } } };
  const ids = (r: ReturnType<typeof stage>) => r.openQuestions.map((q) => q.id);

  it("no other invalid mobile: the question is not asked", () => {
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", "12345"],
      ["Usha Gupta", "Dewas", "Main Road", "9876543210"],
    ]);
    const r = stage(t, customersOnly, link, context);
    expect(ids(r)).toEqual([]);
    expect(r.counts).toMatchObject({ steps: 0, decisions: 0, errors: 0 });
  });

  it("another customer has an invalid mobile: only that one is counted", () => {
    const t = table(headers, [
      ["Meena Bhatt", "Dewas", "Main Road", "12345"],
      ["Usha Gupta", "Dewas", "Main Road", "63XXX XX66"],
    ]);
    const r = stage(t, customersOnly, link, context);
    expect(r.openQuestions.map((q) => [q.id, q.rowCount, q.message])).toEqual([
      ["INVALID_MOBILES", 1, "1 mobile number isn't valid. Import that customer without a mobile?"],
    ]);
    // Answered No: the linked customer carries no error, the other keeps its row error.
    const no = stage(t, customersOnly, { ...link, invalidMobiles: false }, context);
    expect(no.customers.map((c) => c.issues.map((i) => i.field))).toEqual([[], ["mobile"]]);
  });

  it("not linked yet (or created new): still counted", () => {
    const t = table(headers, [["Meena Bhatt", "Dewas", "Main Road", "12345"]]);
    const unanswered = stage(t, customersOnly, {}, context);
    expect(unanswered.openQuestions.map((q) => [q.id, q.rowCount])).toEqual([
      ["INVALID_MOBILES", 1],
      ["DUPLICATE_PEOPLE", 1],
    ]);
    const created = stage(t, customersOnly, { existingCustomers: { "customer:2": { action: "CREATE" } } }, context);
    expect(ids(created)).toEqual(["INVALID_MOBILES"]);
  });

  it("keeps its place in the list of questions", () => {
    const noAddress = mapping("CUSTOMERS_ONLY", { "customer.name": "Name", "customer.region": "Town", "customer.mobile": "Mobile" });
    const r = stage(table(headers, [["Usha Gupta", "Dewas", null, "63XXX XX66"]]), noAddress);
    expect(ids(r)).toEqual(["INVALID_MOBILES", "ADDRESS"]);
  });
});

describe("unsure about a person: nothing is pre-selected, the rows say 'Needs your check'", () => {
  const line = (r: ReturnType<typeof stage>) => r.openQuestions.find((q) => q.id === "DUPLICATE_PEOPLE")?.peopleRows ?? [];
  const chain = (over: Record<string, string | null>) => fullRow({ Item: "Chain", ...over });
  const checks = (r: ReturnType<typeof stage>) =>
    r.pledges.flatMap((p) => p.issues.filter((i) => i.kind === "check").map((i) => [i.rowRef, i.field, i.message]));
  const withMobile = (cells: CellValue[], mobile: string | null): CellValue[] => [...cells, mobile];
  const mobileHeaders = [...FULL_HEADERS, "Mobile"];
  const mobileMapping = mapping("ROW_PER_ITEM", { ...FULL_MAPPING, "customer.mobile": "Mobile" });

  it("Khargone and Sanawad on A-101: no suggestion, one note, no 'used by two customers' error", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), chain({ Town: "Sanawad" })]), perItem);
    expect(line(r)).toEqual([
      { subject: samePersonRegionSubject(2), name: "Ramesh Barde", differs: "region", values: ["Khargone", "Sanawad"], rowCount: 2 },
    ]);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2], [3]]);
    expect(r.pledges.map((p) => [p.rowNumbers, p.issues.filter((i) => i.kind === "error")])).toEqual([[[2, 3], []]]);
    expect(checks(r)).toEqual([
      [
        "pledge:2",
        "pledgeRef",
        "Same name and same pledge number A-101 but a different town. Check whether this is the same person.",
      ],
    ]);
    expect(r.counts).toMatchObject({ errors: 0, steps: 1, decisions: 1, needsCheck: 1 });
  });

  it("answered 'Same person': one customer, one pledge, no note", () => {
    const t = table(FULL_HEADERS, [fullRow(), chain({ Town: "Sanawad" })]);
    const r = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: true } });
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2, 3]]);
    expect(r.pledges.map((p) => p.rowNumbers)).toEqual([[2, 3]]);
    expect(r.counts).toMatchObject({ errors: 0, steps: 0, needsCheck: 0 });
  });

  it("answered 'Different people': two customers, two pledges, the 'used by two customers' error, no note", () => {
    const t = table(FULL_HEADERS, [fullRow(), chain({ Town: "Sanawad" })]);
    const r = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: false } });
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2], [3]]);
    expect(r.pledges.map((p) => [p.rowNumbers, p.issues.map((i) => i.message)])).toEqual([
      [[2], []],
      [[3], ["Pledge number A-101 is used by two customers"]],
    ]);
    expect(r.counts).toMatchObject({ errors: 1, needsCheck: 0 });
  });

  it("a blank town is a different town too: separate customers, one note", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), chain({ Town: null })]), perItem);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2], [3]]);
    expect(checks(r)).toHaveLength(1);
    // The row with no town still has its own "town is required" error; there is no pledge-number error.
    expect(r.pledges.flatMap((p) => p.issues.filter((i) => i.kind === "error"))).toEqual([]);
    expect(r.customers.flatMap((c) => c.issues.map((i) => i.field))).toEqual(["region"]);
  });

  it("Khargone and Sanawad on A-101, Indore on A-103: Indore is never merged unless the owner says so", () => {
    const t = table(FULL_HEADERS, [fullRow(), chain({ Town: "Sanawad" }), chain({ No: "A-103", Town: "Indore" })]);
    const open = stage(t, perItem);
    expect(line(open).map((row) => Object.keys(row).sort())).toEqual([["differs", "name", "rowCount", "subject", "values"]]);
    expect(open.customers.map((c) => [c.rowNumbers, c.data.region])).toEqual([[[2], "Khargone"], [[3], "Sanawad"], [[4], "Indore"]]);
    expect(open.pledges.map((p) => p.rowNumbers)).toEqual([[2, 3], [4]]);
    expect(checks(open).map((c) => c[0])).toEqual(["pledge:2"]); // A-103 has no note
    // Only the owner's explicit "same person" on the line merges rows.
    const same = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: true } });
    expect(same.customers.map((c) => c.rowNumbers)).toEqual([[2, 3, 4]]);
    const different = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: false } });
    expect(different.customers.map((c) => c.rowNumbers)).toEqual([[2], [3], [4]]);
  });

  it("…210 and no mobile on A-101, …211 on A-102: nothing pre-selected, no note", () => {
    const t = table(mobileHeaders, [
      withMobile(fullRow({ No: "A-101" }), "9876543210"),
      withMobile(chain({ No: "A-101" }), null),
      withMobile(fullRow({ No: "A-102" }), "9876543211"),
    ]);
    const r = stage(t, mobileMapping);
    expect(line(r).map((row) => [row.differs, "suggestion" in row, "evidence" in row])).toEqual([["mobile", false, false]]);
    expect(checks(r)).toEqual([]);
    expect(r.counts).toMatchObject({ errors: 0, needsCheck: 0, steps: 1, decisions: 1 });
  });

  it("two different mobiles on one pledge number: one note naming the mobile", () => {
    const t = table(mobileHeaders, [
      withMobile(fullRow({ No: "A-101" }), "9876543210"),
      withMobile(chain({ No: "A-101" }), "9876543211"),
    ]);
    const r = stage(t, mobileMapping);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2, 3]]);
    expect(checks(r).map((c) => c[2])).toEqual([
      "Same name and same pledge number A-101 but a different mobile. Check whether this is the same person.",
    ]);
    expect(stage(t, mobileMapping, { samePerson: { [samePersonAddressSubject(2)]: true } }).counts.needsCheck).toBe(0);
  });

  it("a different address on one pledge number: one note naming the address", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), chain({ Address: "Station Road" })]), perItem);
    expect(checks(r).map((c) => c[2])).toEqual([
      "Same name and same pledge number A-101 but a different address. Check whether this is the same person.",
    ]);
    expect(r.counts.errors).toBe(0);
  });

  it("one row per pledge: a repeated number is a duplicate, with no note", () => {
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ Town: "Sanawad" })]), mapping("ROW_PER_PLEDGE", FULL_MAPPING));
    expect(checks(r)).toEqual([]);
    expect(r.pledges[1]?.issues.map((i) => i.message)).toEqual(["This pledge number is already used by an earlier row"]);
  });
});

describe("an item whose pledge number belongs to two customers is an unplaced item, not a pledge", () => {
  const blankCustomer = { Name: null, Town: null, Address: null };
  const MESSAGE = "Pledge number A-101 belongs to two customers. Choose which pledge this item belongs to.";
  const base = () => [
    fullRow({ No: "A-101" }),
    fullRow({ No: "A-101", Name: "Suresh Patel" }),
    fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
  ];
  const chain = (over: Record<string, string | null> = {}) => fullRow({ No: "A-101", ...blankCustomer, Item: "Chain", ...over });

  it("the C example: 3 real pledges, 1 unplaced item", () => {
    const r = stage(table(FULL_HEADERS, [...base(), chain()]), perItem);
    expect(r.pledges.map((p) => [p.rowNumbers, p.items.map((i) => i.data.itemType)])).toEqual([
      [[2], ["Ring"]],
      [[3], ["Ring"]],
      [[4], ["Ring"]],
    ]);
    expect(r.unplacedItems.map((u) => [u.rowRef, u.rowNumber, u.pledgeRef, u.data.itemType])).toEqual([
      ["item:5", 5, "A-101", "Chain"],
    ]);
    expect(r.unplacedItems[0]?.issues.map((i) => [i.rowRef, i.field, i.kind, i.message])).toEqual([["item:5", "pledgeRef", "error", MESSAGE]]);
    expect(r.customers.map((c) => c.rowNumbers)).toEqual([[2], [3], [4]]);
    expect(r.counts).toMatchObject({ pledges: 3, items: 3, unplacedItems: 1, errors: 2 }); // this one + "used by two customers"
  });

  it("a later row of A-101 cannot join it: Mahesh's reuse is its own pledge with its own error", () => {
    const r = stage(table(FULL_HEADERS, [...base(), chain(), fullRow({ No: "A-103", Name: "Lata Kushwaha" }), fullRow({ No: "A-101", Name: "Mahesh Verma", Item: "Pendant" })]), perItem);
    expect(r.unplacedItems.map((u) => [u.rowNumber, u.data.itemType])).toEqual([[5, "Chain"]]);
    expect(r.pledges.map((p) => [p.pledgeRef, p.customerRef, p.rowNumbers, p.issues.map((i) => i.message)])).toEqual([
      ["A-101", "ramesh barde", [2], []],
      ["A-101 (row 3)", "suresh patel", [3], ["Pledge number A-101 is used by two customers"]],
      ["A-102", "lata kushwaha", [4], []],
      ["A-103", "lata kushwaha", [6], []],
      ["A-101 (row 7)", "mahesh verma", [7], ["Pledge number A-101 is used by two customers"]],
    ]);
    expect(r.counts).toMatchObject({ pledges: 5, unplacedItems: 1, errors: 3 });
  });

  it("blank weights and purity: those errors show beside the placement error", () => {
    const r = stage(table(FULL_HEADERS, [...base(), chain({ Gross: null, Net: null, Purity: null })]), perItem);
    expect(r.unplacedItems[0]?.issues.map((i) => i.field).sort()).toEqual(["grossWeight", "netWeight", "pledgeRef", "purity"]);
    expect(r.unplacedItems[0]?.issues.every((i) => i.kind === "error")).toBe(true);
  });

  it("a blank row directly under it is another unplaced item; so is a later row with the number", () => {
    const r = stage(
      table(FULL_HEADERS, [
        ...base(),
        chain(),
        fullRow({ No: null, ...blankCustomer, Date: null, Amount: null, Item: "Pendant" }),
        fullRow({ No: "A-102", Name: "Lata Kushwaha", Item: "Bangles" }),
        chain({ Item: "Anklet" }),
      ]),
      perItem,
    );
    expect(r.unplacedItems.map((u) => [u.rowNumber, u.pledgeRef, u.data.itemType])).toEqual([
      [5, "A-101", "Chain"],
      [6, "A-101", "Pendant"],
      [8, "A-101", "Anklet"],
    ]);
    expect(r.pledges.map((p) => p.rowNumbers)).toEqual([[2], [3], [4, 7]]);
  });

  it("the number belongs to one customer only: the item joins that pledge, as before", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ No: "A-101" }),
        fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
        fullRow({ No: "A-101", ...blankCustomer, Item: "Chain" }),
      ]),
      perItem,
    );
    expect(r.pledges.map((p) => p.rowNumbers)).toEqual([[2, 4], [3]]);
    expect(r.counts).toMatchObject({ errors: 0, unplacedItems: 0 });
    expect(r.unplacedItems).toEqual([]);
  });

  it("directly under a pledge it still continues that pledge", () => {
    const r = stage(
      table(FULL_HEADERS, [
        fullRow({ No: "A-101" }),
        fullRow({ No: "A-101", Name: "Suresh Patel" }),
        fullRow({ No: "A-101", ...blankCustomer, Item: "Chain" }),
      ]),
      perItem,
    );
    expect(r.pledges.map((p) => p.rowNumbers)).toEqual([[2], [3, 4]]);
    expect(r.counts.unplacedItems).toBe(0);
  });
});

describe("an open line's provisional pledge shows no 'different values' errors; its check covers them", () => {
  const t = table(FULL_HEADERS, [
    fullRow({ Date: "2026-04-03", Amount: "5000" }),
    fullRow({ Town: "Sanawad", Item: "Chain", Date: "2026-05-01", Amount: "9000" }),
  ]);
  const messages = (r: ReturnType<typeof stage>) => r.pledges.flatMap((p) => p.issues.map((i) => `${i.kind}:${i.field}`));

  it("open: only the check, no contradiction errors", () => {
    const r = stage(t, perItem);
    expect(messages(r)).toEqual(["check:pledgeRef"]);
    expect(r.counts).toMatchObject({ errors: 0, needsCheck: 1 });
  });

  it("'Same person': the errors appear because the values really differ", () => {
    const r = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: true } });
    expect(messages(r)).toEqual(["error:pledgeDate", "error:loanAmount"]);
    expect(r.counts).toMatchObject({ errors: 2, needsCheck: 0 });
  });

  it("'Different people': two pledges, the number error only, no contradiction", () => {
    const r = stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: false } });
    expect(r.pledges.map((p) => p.rowNumbers)).toEqual([[2], [3]]);
    expect(messages(r)).toEqual(["error:pledgeRef"]);
  });

  it("an address/mobile check covers the same contradiction too", () => {
    const r = stage(
      table(FULL_HEADERS, [fullRow(), fullRow({ Address: "Station Road", Item: "Chain", Date: "2026-05-01", Amount: "9000" })]),
      perItem,
    );
    expect(messages(r)).toEqual(["check:pledgeRef"]);
  });
});
