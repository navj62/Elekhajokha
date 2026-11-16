// What the commit writes for one staged customer or pledge, and the
// fingerprint undo compares. Pure: no database. Also run under
// TZ=Asia/Kolkata: no date may move with the machine's timezone.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { CommitDataError, buildCustomer, buildPledge } from "../../lib/import/commit/build";
import { customerFingerprint, pledgeFingerprint } from "../../lib/import/commit/fingerprint";
import { CALCULATION_VERSION } from "../../lib/pledgeConstants";
import { metalContent } from "../../lib/weights";

const pledge = (over: Record<string, unknown> = {}) => ({
  customerRef: "ramesh barde",
  pledgeRef: "A-101",
  pledgeDate: "2024-04-03",
  loanAmount: "5000.50",
  interestRate: "24",
  compoundingDuration: "YEARLY",
  status: "ACTIVE",
  ...over,
});
const item = (over: Record<string, unknown> = {}) => ({
  itemType: "Ring",
  metalType: "GOLD",
  grossWeight: "4",
  netWeight: "3.5",
  purity: "91.6",
  ...over,
});

describe("buildCustomer", () => {
  it("names every field; blanks become null", () => {
    expect(buildCustomer({ customerRef: "ramesh barde", name: "Ramesh Barde", region: "Khargone", address: "Bus Stand", mobile: "", gender: "male" })).toEqual({
      name: "Ramesh Barde",
      region: "Khargone",
      address: "Bus Stand",
      mobile: null,
      gender: "Male",
      aadharNo: null,
      remark: null,
      idProofImg: null,
      customerImg: null,
    });
  });

  it("refuses a row that no longer passes the schema, and an unknown key", () => {
    expect(() => buildCustomer({ customerRef: "x", name: "X", region: "", address: "A" })).toThrow(CommitDataError);
    expect(() => buildCustomer({ customerRef: "x", name: "X", region: "R", address: "A", userId: "someone-else" })).toThrow(CommitDataError);
  });
});

describe("buildPledge", () => {
  it("dates are midnight UTC of the day in the file, whatever the machine's timezone", () => {
    const built = buildPledge(pledge(), [item()]);
    expect(built.pledgeDate.toISOString()).toBe("2024-04-03T00:00:00.000Z");
    expect(built.createdAt.toISOString()).toBe("2024-04-03T00:00:00.000Z");
    expect(built.pledgeDate.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })).toBe("2024-04-03");
  });

  it("items are 1 ms apart from the pledge time, in sheet order", () => {
    const built = buildPledge(pledge(), [item(), item({ itemType: "Chain" }), item({ itemType: "Anklet", metalType: "SILVER" })]);
    expect(built.items.map((i) => i.createdAt.toISOString())).toEqual([
      "2024-04-03T00:00:00.000Z",
      "2024-04-03T00:00:00.001Z",
      "2024-04-03T00:00:00.002Z",
    ]);
    expect(built.items.map((i) => i.itemType)).toEqual(["Ring", "Chain", "Anklet"]);
  });

  it("metal content per item is the pledge route's metalContent at 3 dp; totals are Decimal sums per metal", () => {
    const built = buildPledge(pledge(), [
      item({ netWeight: "3.333", purity: "91.6" }),
      item({ netWeight: "1.111", purity: "75" }),
      item({ metalType: "SILVER", grossWeight: "120", netWeight: "100.1", purity: "80.55" }),
    ]);
    expect(built.items.map((i) => i.netWeightOfMetal.toFixed(3))).toEqual([
      metalContent("3.333", "91.6").toFixed(3),
      metalContent("1.111", "75").toFixed(3),
      metalContent("100.1", "80.55").toFixed(3),
    ]);
    expect(built.netWeightOfGold.toFixed(3)).toBe("3.886"); // 3.053 + 0.833, rounded per item first
    expect(built.netWeightOfSilver.toFixed(3)).toBe("80.631");
    expect(built.netWeightOfGold).toBeInstanceOf(Prisma.Decimal);
  });

  it("money, weight, purity and rate are the staged text exactly, as Decimals", () => {
    const built = buildPledge(pledge({ loanAmount: "125000.05", interestRate: "18.75", durationMonths: "6.5" }), [item({ grossWeight: "10.125", netWeight: "9.875", purity: "91.67" })]);
    expect(built.loanAmount.toString()).toBe("125000.05");
    expect(built.interestRate.toString()).toBe("18.75");
    expect(built.durationMonths?.toString()).toBe("6.5");
    expect(built.items[0]?.grossWeight.toString()).toBe("10.125");
    expect(built.items[0]?.netWeight.toString()).toBe("9.875");
    expect(built.items[0]?.purity.toString()).toBe("91.67");
    expect(built.calculationVersion).toBe(CALCULATION_VERSION);
  });

  it("ACTIVE: no release date, no sale price; allowCompounding defaults to true", () => {
    const built = buildPledge(pledge(), [item()]);
    expect(built).toMatchObject({ status: "ACTIVE", releaseDate: null, salePrice: null, allowCompounding: true, durationMonths: null, remark: null, itemPhoto: null });
    expect(buildPledge(pledge({ allowCompounding: "No" }), [item()]).allowCompounding).toBe(false);
  });

  it("RELEASED: status and release date only", () => {
    const built = buildPledge(pledge({ status: "RELEASED", releaseDate: "2024-09-01" }), [item()]);
    expect(built.status).toBe("RELEASED");
    expect(built.releaseDate?.toISOString()).toBe("2024-09-01T00:00:00.000Z");
    expect(built.salePrice).toBeNull();
    expect(Object.keys(built)).not.toContain("totalInterest");
    expect(Object.keys(built)).not.toContain("receivableAmount");
  });

  it("SOLD: the sale price as given", () => {
    const built = buildPledge(pledge({ status: "SOLD", salePrice: "7250.75" }), [item()]);
    expect(built.status).toBe("SOLD");
    expect(built.salePrice?.toString()).toBe("7250.75");
    expect(built.releaseDate).toBeNull();
  });

  it("OVERDUE, a pledge without items and an unknown key are refused", () => {
    expect(() => buildPledge(pledge({ status: "OVERDUE" }), [item()])).toThrow(CommitDataError);
    expect(() => buildPledge(pledge(), [])).toThrow(CommitDataError);
    expect(() => buildPledge(pledge({ customerId: "someone-else" }), [item()])).toThrow(CommitDataError);
    expect(() => buildPledge(null, [item()])).toThrow(CommitDataError);
  });
});

describe("fingerprints", () => {
  const customer = {
    name: "Ramesh Barde",
    region: "Khargone",
    address: "Bus Stand",
    mobile: null,
    gender: null,
    aadharNo: null,
    remark: null,
    idProofImg: null,
    customerImg: null,
    isPinned: false,
    isPortalBlocked: false,
    deletedAt: null,
  };

  it("customer: the same values give the same hash; blank and missing text are the same", () => {
    expect(customerFingerprint(customer)).toBe(customerFingerprint({ ...customer, mobile: "", remark: "" }));
    expect(customerFingerprint(customer)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("customer: every owner-editable value changes the hash", () => {
    const base = customerFingerprint(customer);
    const edits: Partial<typeof customer>[] = [
      { name: "Ramesh Barde Jr" },
      { region: "Sanawad" },
      { address: "Main Road" },
      { mobile: "9876543210" } as never,
      { remark: "note" } as never,
      { isPinned: true },
      { isPortalBlocked: true },
      { deletedAt: new Date("2026-01-01T00:00:00Z") } as never,
    ];
    for (const edit of edits) expect(customerFingerprint({ ...customer, ...edit })).not.toBe(base);
  });

  it("pledge: what is written and what is read back hash the same, whatever the Decimal's scale", () => {
    const built = buildPledge(pledge({ status: "RELEASED", releaseDate: "2024-09-01" }), [item(), item({ metalType: "SILVER" })]);
    const written = pledgeFingerprint({ ...built, customerId: "c1", totalInterest: null, receivableAmount: null });
    // As Postgres returns them: fixed scale.
    const readBack = pledgeFingerprint({
      ...built,
      customerId: "c1",
      totalInterest: null,
      receivableAmount: null,
      loanAmount: new Prisma.Decimal("5000.50"),
      interestRate: new Prisma.Decimal("24.00"),
      items: built.items.map((i) => ({ ...i, grossWeight: new Prisma.Decimal(i.grossWeight.toFixed(3)), purity: new Prisma.Decimal(i.purity.toFixed(2)) })),
    });
    expect(readBack).toBe(written);
  });

  it("pledge: a release, another customer or a changed item changes the hash", () => {
    const built = buildPledge(pledge(), [item()]);
    const values = { ...built, customerId: "c1", totalInterest: null, receivableAmount: null };
    const base = pledgeFingerprint(values);
    expect(pledgeFingerprint({ ...values, status: "RELEASED", releaseDate: new Date("2025-01-01") })).not.toBe(base);
    expect(pledgeFingerprint({ ...values, receivableAmount: "5600" })).not.toBe(base);
    expect(pledgeFingerprint({ ...values, customerId: "c2" })).not.toBe(base);
    expect(pledgeFingerprint({ ...values, items: [{ ...values.items[0]!, quantity: 2 }] })).not.toBe(base);
    expect(pledgeFingerprint({ ...values, items: [] })).not.toBe(base);
  });
});
