// Fixtures for the staging tests: a table from plain arrays, a mapping from a
// short { field: column } object, and the default item-type catalogue.

import { FIELD_KEYS, type FieldKey, type Layout } from "../../../lib/import/ai/fields";
import type { ColumnMapping, FieldMapping } from "../../../lib/import/ai/mappingSchema";
import type { CellValue, Table } from "../../../lib/import/parse";
import {
  type CatalogueItemType,
  type FileAnswers,
  type StageContext,
  type StageResult,
  stageImport,
} from "../../../lib/import/stage";

export const NOW = new Date("2026-11-13T00:00:00Z");

export const CATALOGUE: CatalogueItemType[] = [
  "Ring",
  "Necklace",
  "Bangles",
  "Chain",
  "Earrings",
  "Bracelet",
  "Anklet",
  "Pendant",
  "Bangle Set",
  "Other",
].map((label, i) => ({ id: `type-${i}`, label, isDefault: true }));

/** Data rows start on sheet row 2 (the header is row 1). */
export function table(headers: string[], rows: CellValue[][]): Table {
  return {
    headerRowNumber: 1,
    headers,
    rows: rows.map((cells, i) => ({ rowNumber: i + 2, cells })),
    skipped: { blank: 0, total: 0, note: 0, repeatedHeader: 0 },
  };
}

export function mapping(layout: Layout, columns: Partial<Record<FieldKey, string | null>>): ColumnMapping {
  const fields = {} as Record<FieldKey, FieldMapping>;
  for (const key of FIELD_KEYS) fields[key] = { column: columns[key] ?? null, confidence: 1 };
  return { layout, fields, questions: [] };
}

export function stage(
  t: Table,
  m: ColumnMapping,
  answers: FileAnswers = {},
  context: Partial<StageContext> = {},
): StageResult {
  return stageImport({
    table: t,
    merges: [],
    mapping: m,
    answers,
    context: { itemTypes: CATALOGUE, existingCustomers: [], ...context },
    now: NOW,
  });
}

export const questionIds = (result: StageResult): string[] => result.openQuestions.map((q) => q.id);

/** A complete one-item-per-row ledger: every column present, nothing to ask. */
export const FULL_HEADERS = ["No", "Name", "Town", "Address", "Date", "Amount", "Rate", "Compounding", "Item", "Metal", "Gross", "Net", "Purity"];
export const FULL_MAPPING: Partial<Record<FieldKey, string>> = {
  "pledge.pledgeRef": "No",
  "customer.name": "Name",
  "customer.region": "Town",
  "customer.address": "Address",
  "pledge.pledgeDate": "Date",
  "pledge.loanAmount": "Amount",
  "pledge.interestRate": "Rate",
  "pledge.compoundingDuration": "Compounding",
  "item.itemType": "Item",
  "item.metalType": "Metal",
  "item.grossWeight": "Gross",
  "item.netWeight": "Net",
  "item.purity": "Purity",
};
export const fullRow = (over: Partial<Record<string, CellValue>> = {}): CellValue[] => {
  const base: Record<string, CellValue> = {
    No: "A-101",
    Name: "Ramesh Barde",
    Town: "Khargone",
    Address: "Bus Stand",
    Date: "2026-04-03",
    Amount: "5000",
    Rate: "24",
    Compounding: "Yearly",
    Item: "Ring",
    Metal: "Gold",
    Gross: "4",
    Net: "3.5",
    Purity: "22K",
  };
  return FULL_HEADERS.map((h) => (h in over ? (over[h] ?? null) : (base[h] ?? null)));
};
