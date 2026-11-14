// Regressions from the Phase 3 review: each test is the reviewer's example.

import { describe, expect, it } from "vitest";
import { samePersonAddressSubject, samePersonRegionSubject } from "../../../lib/import/stage";
import { mapping, stage, table } from "./helpers";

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
