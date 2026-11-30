// lib/import/ui/fieldLabels.ts
//
// Owner-facing names of the import's target fields, and how each is edited in
// the preview. Typed as exhaustive over FieldKey: a field added to the target
// schema is a compile error here until it has a label.

import { FIELD_KEYS, type FieldKey, isRequiredField } from "../ai/fields";

export const FIELD_LABELS: Readonly<Record<FieldKey, string>> = {
  "customer.name": "Customer name",
  "customer.region": "Town / region",
  "customer.address": "Address",
  "customer.mobile": "Mobile",
  "customer.gender": "Gender",
  "customer.aadharNo": "Aadhaar number",
  "customer.remark": "Customer note",
  "customer.idProofImg": "ID proof photo (link)",
  "customer.customerImg": "Customer photo (link)",
  "pledge.pledgeRef": "Pledge number",
  "pledge.pledgeDate": "Pledge date",
  "pledge.loanAmount": "Loan amount (₹)",
  "pledge.interestRate": "Interest rate (% per year)",
  "pledge.compoundingDuration": "Compounding",
  "pledge.status": "Status",
  "pledge.allowCompounding": "Compound interest?",
  "pledge.itemPhoto": "Pledge photo (link)",
  "pledge.remark": "Pledge note",
  "pledge.durationMonths": "Loan period (months)",
  "pledge.releaseDate": "Release date",
  "pledge.salePrice": "Sale price (₹)",
  "item.itemType": "Item type",
  "item.metalType": "Metal",
  "item.grossWeight": "Gross weight (g)",
  "item.netWeight": "Net weight (g)",
  "item.purity": "Purity (%)",
  "item.itemName": "Item name",
  "item.quantity": "Quantity",
};

export type FieldGroup = "customer" | "pledge" | "item";

export const GROUP_LABELS: Readonly<Record<FieldGroup, string>> = {
  customer: "Customer",
  pledge: "Pledge",
  item: "Item",
};

export const groupOf = (field: FieldKey): FieldGroup => field.split(".")[0] as FieldGroup;

/** Fields of one group, in the target schema's order. */
export const fieldsOf = (group: FieldGroup): FieldKey[] => FIELD_KEYS.filter((field) => groupOf(field) === group);

export { isRequiredField };

export type SelectOption = { value: string; label: string };

/**
 * How a field is edited in the preview. Every value goes to the server as text
 * (the owner's own typing, never parsed in the browser); the server normalizes
 * it like a file value, in the app's units (grams, percent per year, months).
 */
export type FieldInput =
  | { kind: "text" }
  | { kind: "decimal" }
  | { kind: "date" }
  | { kind: "tel" }
  | { kind: "select"; options: SelectOption[] }
  | { kind: "itemType" };

const YES_NO: SelectOption[] = [
  { value: "Yes", label: "Yes" },
  { value: "No", label: "No" },
];

/** Select values are words the staging engine reads (lib/import/stage/status.ts, metal.ts, targetSchema.ts). */
export const FIELD_INPUTS: Readonly<Partial<Record<FieldKey, FieldInput>>> = {
  "customer.mobile": { kind: "tel" },
  "customer.gender": {
    kind: "select",
    options: [
      { value: "Male", label: "Male" },
      { value: "Female", label: "Female" },
      { value: "Other", label: "Other" },
    ],
  },
  "pledge.pledgeDate": { kind: "date" },
  "pledge.releaseDate": { kind: "date" },
  "pledge.loanAmount": { kind: "decimal" },
  "pledge.interestRate": { kind: "decimal" },
  "pledge.durationMonths": { kind: "decimal" },
  "pledge.salePrice": { kind: "decimal" },
  "pledge.compoundingDuration": {
    kind: "select",
    options: [
      { value: "MONTHLY", label: "Monthly" },
      { value: "HALFYEARLY", label: "Half-yearly" },
      { value: "YEARLY", label: "Yearly" },
    ],
  },
  "pledge.status": {
    kind: "select",
    options: [
      { value: "Active", label: "Active" },
      { value: "Released", label: "Released" },
      { value: "Sold", label: "Sold" },
    ],
  },
  "pledge.allowCompounding": { kind: "select", options: YES_NO },
  "item.itemType": { kind: "itemType" },
  "item.metalType": {
    kind: "select",
    options: [
      { value: "Gold", label: "Gold" },
      { value: "Silver", label: "Silver" },
    ],
  },
  "item.grossWeight": { kind: "decimal" },
  "item.netWeight": { kind: "decimal" },
  "item.purity": { kind: "decimal" },
  "item.quantity": { kind: "decimal" },
};

export const inputOf = (field: FieldKey): FieldInput => FIELD_INPUTS[field] ?? { kind: "text" };

/** Short labels for the layout choice on the mapping screen. */
export const LAYOUT_LABELS = {
  ROW_PER_PLEDGE: "One row per pledge",
  ROW_PER_ITEM: "One row per item (several rows can be one pledge)",
  CUSTOMERS_ONLY: "Customers only (no pledges)",
  UNSURE: "Not sure: ask me later",
} as const;
