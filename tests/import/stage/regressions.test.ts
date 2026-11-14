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
