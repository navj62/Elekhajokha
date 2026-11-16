// lib/import/commit/fingerprint.ts
//
// What undo compares. At commit, each created customer and pledge gets a
// SHA-256 of the values the import wrote (ImportedRecord.fingerprint). Undo
// recomputes it from the live rows: a different hash means the owner changed
// something since, and undo is refused.
//
// Only owner-editable values are hashed. Left out on purpose: `updatedAt`,
// `viewToken`, and the five `last*` risk columns that the evaluate-risk job
// rewrites on its own (an automatic update must never block undo).
//
// A hash only: no personal data is copied anywhere. Server-only.

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";

type DecimalLike = Prisma.Decimal | string | number;

/** Blank and missing text are the same value: a form that saves "" for an empty field changed nothing. */
const text = (value: string | null | undefined): string => (value ?? "").trim();
const flag = (value: boolean): string => (value ? "1" : "0");
const date = (value: Date | null | undefined): string => (value ? value.toISOString() : "");
const decimal = (value: DecimalLike | null | undefined, scale: number): string =>
  value === null || value === undefined ? "" : new Prisma.Decimal(value).toFixed(scale);

function hash(kind: string, parts: readonly (string | readonly string[])[]): string {
  return createHash("sha256").update(JSON.stringify([kind, ...parts])).digest("hex");
}

export type CustomerValues = {
  name: string;
  region: string;
  address: string;
  mobile: string | null;
  gender: string | null;
  aadharNo: string | null;
  remark: string | null;
  idProofImg: string | null;
  customerImg: string | null;
  isPinned: boolean;
  isPortalBlocked: boolean;
  deletedAt: Date | null;
};

export function customerFingerprint(customer: CustomerValues): string {
  return hash("customer", [
    text(customer.name),
    text(customer.region),
    text(customer.address),
    text(customer.mobile),
    text(customer.gender),
    text(customer.aadharNo),
    text(customer.remark),
    text(customer.idProofImg),
    text(customer.customerImg),
    flag(customer.isPinned),
    flag(customer.isPortalBlocked),
    date(customer.deletedAt),
  ]);
}

export type PledgeItemValues = {
  itemType: string;
  metalType: string;
  itemName: string | null;
  quantity: number;
  grossWeight: DecimalLike;
  netWeight: DecimalLike;
  purity: DecimalLike;
  netWeightOfMetal: DecimalLike;
};

export type PledgeValues = {
  customerId: string;
  pledgeDate: Date;
  loanAmount: DecimalLike;
  interestRate: DecimalLike;
  compoundingDuration: string;
  allowCompounding: boolean;
  status: string;
  releaseDate: Date | null;
  salePrice: DecimalLike | null;
  durationMonths: DecimalLike | null;
  remark: string | null;
  itemPhoto: string | null;
  netWeightOfGold: DecimalLike;
  netWeightOfSilver: DecimalLike;
  totalInterest: DecimalLike | null;
  receivableAmount: DecimalLike | null;
  /** In `createdAt` order (the order they were written in). */
  items: readonly PledgeItemValues[];
};

export function pledgeFingerprint(pledge: PledgeValues): string {
  return hash("pledge", [
    pledge.customerId,
    date(pledge.pledgeDate),
    decimal(pledge.loanAmount, 2),
    decimal(pledge.interestRate, 2),
    pledge.compoundingDuration,
    flag(pledge.allowCompounding),
    pledge.status,
    date(pledge.releaseDate),
    decimal(pledge.salePrice, 2),
    decimal(pledge.durationMonths, 2),
    text(pledge.remark),
    text(pledge.itemPhoto),
    decimal(pledge.netWeightOfGold, 3),
    decimal(pledge.netWeightOfSilver, 3),
    decimal(pledge.totalInterest, 2),
    decimal(pledge.receivableAmount, 2),
    ...pledge.items.map((item) => [
      text(item.itemType),
      item.metalType,
      text(item.itemName),
      String(item.quantity),
      decimal(item.grossWeight, 3),
      decimal(item.netWeight, 3),
      decimal(item.purity, 2),
      decimal(item.netWeightOfMetal, 3),
    ]),
  ]);
}
