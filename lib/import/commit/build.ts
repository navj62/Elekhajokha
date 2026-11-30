// lib/import/commit/build.ts
//
// From a staged row's values to exactly what the commit writes. Pure: no
// database. The values are parsed again through the target schemas (strict),
// and every field is named one by one: nothing from a staged object is ever
// spread into a Prisma call (docs/import-feature.md §14).
//
// Computed fields are set the way the pledge-create route sets them
// (app/api/customers/[customerId]/pledges/route.ts): `new Date("YYYY-MM-DD")`
// for dates (midnight UTC, so the IST day is the day in the file),
// `metalContent` per item rounded to 3 dp and then summed, items 1 ms apart.
// What that route leaves unset stays unset.

import "server-only";
import { Prisma } from "@prisma/client";
import { CALCULATION_VERSION } from "@/lib/pledgeConstants";
import { metalContent } from "@/lib/weights";
import { CustomerImportSchema, PledgeImportSchema } from "../targetSchema";

/** A staged row that no longer passes its schema. Carries no value and no message. */
export class CommitDataError extends Error {
  constructor(readonly kind: "CUSTOMER" | "PLEDGE") {
    super("staged row is not valid");
    this.name = "CommitDataError";
  }
}

export type CustomerWrite = {
  name: string;
  region: string;
  address: string;
  mobile: string | null;
  gender: "Male" | "Female" | "Other" | null;
  aadharNo: string | null;
  remark: string | null;
  idProofImg: string | null;
  customerImg: string | null;
};

export function buildCustomer(values: unknown): CustomerWrite {
  const parsed = CustomerImportSchema.safeParse(values);
  if (!parsed.success) throw new CommitDataError("CUSTOMER");
  const c = parsed.data;
  return {
    name: c.name,
    region: c.region,
    address: c.address,
    mobile: c.mobile ?? null,
    gender: c.gender ?? null,
    aadharNo: c.aadharNo ?? null,
    remark: c.remark ?? null,
    idProofImg: c.idProofImg ?? null,
    customerImg: c.customerImg ?? null,
  };
}

export type ItemWrite = {
  createdAt: Date;
  itemType: string;
  metalType: "GOLD" | "SILVER";
  itemName: string | null;
  quantity: number;
  grossWeight: Prisma.Decimal;
  netWeight: Prisma.Decimal;
  purity: Prisma.Decimal;
  netWeightOfMetal: Prisma.Decimal;
};

export type PledgeWrite = {
  pledgeDate: Date;
  /** Backdated: the pledge date. */
  createdAt: Date;
  loanAmount: Prisma.Decimal;
  interestRate: Prisma.Decimal;
  compoundingDuration: "MONTHLY" | "HALFYEARLY" | "YEARLY";
  allowCompounding: boolean;
  status: "ACTIVE" | "RELEASED" | "SOLD";
  releaseDate: Date | null;
  salePrice: Prisma.Decimal | null;
  durationMonths: Prisma.Decimal | null;
  remark: string | null;
  itemPhoto: string | null;
  netWeightOfGold: Prisma.Decimal;
  netWeightOfSilver: Prisma.Decimal;
  calculationVersion: number;
  items: ItemWrite[];
};

/** `values` is the staged pledge (without items); `items` are its staged items in sheet order. */
export function buildPledge(values: unknown, items: readonly unknown[]): PledgeWrite {
  const own = values !== null && typeof values === "object" && !Array.isArray(values) ? (values as Record<string, unknown>) : null;
  if (own === null) throw new CommitDataError("PLEDGE");
  const parsed = PledgeImportSchema.safeParse({ ...own, items: [...items] });
  if (!parsed.success) throw new CommitDataError("PLEDGE");
  const p = parsed.data;

  const pledgeDate = new Date(p.pledgeDate);
  const zero = new Prisma.Decimal(0);
  let gold = zero;
  let silver = zero;
  const written: ItemWrite[] = p.items.map((item, index) => {
    const metal = new Prisma.Decimal(metalContent(item.netWeight, item.purity).toFixed(3));
    if (item.metalType === "GOLD") gold = gold.plus(metal);
    else silver = silver.plus(metal);
    return {
      createdAt: new Date(pledgeDate.getTime() + index),
      itemType: item.itemType,
      metalType: item.metalType,
      itemName: item.itemName ?? null,
      quantity: item.quantity,
      grossWeight: new Prisma.Decimal(item.grossWeight),
      netWeight: new Prisma.Decimal(item.netWeight),
      purity: new Prisma.Decimal(item.purity),
      netWeightOfMetal: metal,
    };
  });

  return {
    pledgeDate,
    createdAt: pledgeDate,
    loanAmount: new Prisma.Decimal(p.loanAmount),
    interestRate: new Prisma.Decimal(p.interestRate),
    compoundingDuration: p.compoundingDuration,
    // Absent → true, as in the pledge-create route and the column default.
    allowCompounding: p.allowCompounding ?? true,
    status: p.status,
    // RELEASED: status and release date only. Interest, receivable and the other release figures stay empty.
    releaseDate: p.status !== "ACTIVE" && p.releaseDate !== undefined ? new Date(p.releaseDate) : null,
    salePrice: p.status === "SOLD" && p.salePrice !== undefined ? new Prisma.Decimal(p.salePrice) : null,
    durationMonths: p.durationMonths === undefined ? null : new Prisma.Decimal(p.durationMonths),
    remark: p.remark ?? null,
    itemPhoto: p.itemPhoto ?? null,
    netWeightOfGold: gold,
    netWeightOfSilver: silver,
    calculationVersion: CALCULATION_VERSION,
    items: written,
  };
}
