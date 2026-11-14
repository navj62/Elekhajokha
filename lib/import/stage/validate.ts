// lib/import/stage/validate.ts
//
// Runs the target schemas (lib/import/targetSchema.ts, the contract) over the
// staged drafts and turns what they reject into ImportIssues. A field that
// already carries an issue, or that waits for a file-wide answer, is not
// reported a second time.

import type { z } from "zod";
import { CustomerImportSchema, PledgeImportSchema, PledgeItemImportSchema } from "../targetSchema";
import type { ImportIssue } from "../types";
import type { CustomerDraft } from "./customers";
import type { ItemDraft } from "./items";
import type { PledgeDraft } from "./pledges";
import type { Draft } from "./run";

type Issue = z.core.$ZodIssue;

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function messageFor(issue: Issue, value: unknown): string {
  if (isBlank(value)) return "This field is required";
  if (issue.code === "invalid_value") return `Use one of: ${issue.values.map(String).join(", ")}`;
  if (issue.message === "Invalid input") return "Not a valid value";
  return issue.message;
}

/** Adds the schema's findings for one draft; `found` holds [field, zod issue] pairs. */
function report(draft: Draft, rowRef: string, found: readonly [string, Issue][]): void {
  const failed = new Set(found.map(([field]) => field));
  const seen = new Set<string>();
  for (const [field, issue] of found) {
    if (seen.has(field) || draft.pending.has(field)) continue;
    if (draft.issues.some((existing) => existing.field === field)) continue;
    const source = draft.mirrors[field];
    if (source !== undefined && (failed.has(source) || draft.issues.some((existing) => existing.field === source))) continue;
    seen.add(field);
    const added: ImportIssue = { rowRef, field, kind: "error", message: messageFor(issue, draft.data[field]) };
    draft.issues.push(added);
  }
}

export function validateCustomer(customer: CustomerDraft): void {
  // A linked customer already exists and is not changed, so nothing is checked.
  if (customer.link !== null) return;
  const result = CustomerImportSchema.safeParse(customer.data);
  if (result.success) return;
  const draft: Draft = { data: customer.data, raw: customer.raw, issues: customer.issues, pending: customer.pending, mirrors: {} };
  report(
    draft,
    customer.rowRef,
    result.error.issues.map((issue) => [String(issue.path[0] ?? "name"), issue]),
  );
}

/** An unplaced item is checked like any other item: its own schema errors show beside the placement error. */
export function validateItem(item: ItemDraft): void {
  const result = PledgeItemImportSchema.safeParse(item.data);
  if (result.success) return;
  report(
    item,
    item.rowRef,
    result.error.issues.map((issue) => [String(issue.path[0] ?? "itemType"), issue]),
  );
}

export function validatePledge(pledge: PledgeDraft): void {
  const result = PledgeImportSchema.safeParse({ ...pledge.data, items: pledge.items.map((item) => item.data) });
  if (result.success) return;
  const own: [string, Issue][] = [];
  const perItem = new Map<number, [string, Issue][]>();
  for (const issue of result.error.issues) {
    const [head, index, field] = issue.path;
    if (head === "items" && typeof index === "number") {
      const list = perItem.get(index) ?? [];
      list.push([String(field ?? "itemType"), issue]);
      perItem.set(index, list);
    } else {
      own.push([String(head ?? "pledgeRef"), issue]);
    }
  }
  report(pledge, pledge.rowRef, own);
  for (const [index, found] of perItem) {
    const item = pledge.items[index];
    if (item) report(item, item.rowRef, found);
  }
}
