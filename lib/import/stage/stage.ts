// lib/import/stage/stage.ts
//
// stageImport: a parsed table + a confirmed mapping + the answers given so
// far -> staged customers, pledges and items with their issues, the open
// file-wide questions, notices and counts. Pure: no database, no network.
// Run it again with more answers and the open questions shrink.

import type { ImportIssue } from "../types";
import { fillDownMerges, resolveColumns, withoutEmptyColumns } from "./columns";
import { EXISTING_OPTIONS, SAME_PERSON_OPTIONS, stageCustomers } from "./customers";
import { type PledgeDraft, continuationRows, rowPledgeNumbers, stagePledges } from "./pledges";
import { type Run, ask } from "./run";
import { type SettledItemTypes, settleItemTypes } from "./itemTypes";
import type { Notice, StageInput, StageLayout, StageResult, StagedCustomer, StagedPledge, StagedUnplacedItem } from "./types";
import { validateCustomer, validateItem, validatePledge } from "./validate";
import { LAYOUT_OPTIONS } from "./options";

function noticeMessage(notice: Notice): string {
  const n = notice.rowNumbers.length;
  if (notice.kind === "PHOTO_DROPPED") {
    return `${n} photo value${n === 1 ? " is" : "s are"} not https links (for example file names) and ${n === 1 ? "was" : "were"} not imported.`;
  }
  if (notice.kind === "SEVERAL_ITEMS") {
    return `${n} row${n === 1 ? " looks" : "s look"} like several items in one cell. Each is kept as one item; edit ${n === 1 ? "it" : "them"} in the preview.`;
  }
  return notice.message;
}

/** Turns what the rows collected into the review tables and the counted questions. Each is one step. */
function addTables(run: Run, itemTypes: SettledItemTypes): void {
  const purity = run.questions.get("PURITY");
  if (purity) purity.combos = [...run.combos.values()];

  // The Item types step is one step while a line needs a type or a metal, or a type and metal pair a purity.
  const purityRows = [...run.purityNeeded.values()];
  const types = itemTypes.lines.filter((line) => line.needsType).length;
  const metals = itemTypes.lines.filter((line) => line.needsMetal).length;
  if (types + metals + purityRows.length > 0) {
    run.questions.set("ITEM_SETUP", {
      id: "ITEM_SETUP",
      kind: "ITEM_SETUP",
      field: "item.itemType",
      message: "Set up the items in this file: choose the item type and the metal where the file does not say.",
      ...(purityRows.length > 0 ? { purityRows } : {}),
      rowCount: itemTypes.openRows,
      decisions: types + metals + purityRows.length,
    });
  }

  const peopleRows = [...run.duplicates.values()];
  if (peopleRows.length > 0) {
    run.questions.set("DUPLICATE_PEOPLE", {
      id: "DUPLICATE_PEOPLE",
      kind: "DUPLICATE_PEOPLE",
      field: "customer.name",
      message:
        "These names appear more than once with different details, or match a customer you already have. Decide each one: same person or different, link or new.",
      options: [...SAME_PERSON_OPTIONS, ...EXISTING_OPTIONS],
      peopleRows,
      rowCount: peopleRows.reduce((sum, row) => sum + row.rowCount, 0),
      decisions: peopleRows.length,
    });
  }

  const mobiles = run.questions.get("INVALID_MOBILES");
  if (mobiles) {
    const n = mobiles.rowCount;
    mobiles.message = `${n} mobile number${n === 1 ? " isn't" : "s aren't"} valid. Import ${n === 1 ? "that customer" : "those customers"} without a mobile?`;
  }
  const tola = run.questions.get("TOLA");
  if (tola) {
    const n = tola.rowCount;
    tola.message = `${n} weight${n === 1 ? " is" : "s are"} written in tola. How many grams is one tola in this file?`;
  }
}

function toStagedPledge(pledge: PledgeDraft): StagedPledge {
  return {
    rowRef: pledge.rowRef,
    pledgeRef: pledge.pledgeRef,
    customerRef: pledge.customerRef,
    rowNumbers: pledge.rowNumbers,
    data: pledge.data,
    raw: pledge.raw,
    items: pledge.items.map((item) => ({
      rowRef: item.rowRef,
      rowNumber: item.rowNumber,
      data: item.data,
      raw: item.raw,
      issues: item.issues,
      ...(item.ownType ? { ownType: true as const } : {}),
    })),
    issues: pledge.issues,
  };
}

export function stageImport(input: StageInput): StageResult {
  const { table, mapping, answers, context } = input;
  const rows = fillDownMerges(table.rows, input.merges);
  const run: Run = {
    headers: table.headers,
    rows,
    cols: withoutEmptyColumns(resolveColumns(table.headers, mapping), rows),
    answers,
    context,
    changes: input.rowChanges ?? {},
    now: input.now ?? new Date(),
    questions: new Map(),
    notices: new Map(),
    combos: new Map(),
    typeRequests: [],
    purityNeeded: new Map(),
    duplicates: new Map(),
  };

  let layout: StageLayout | "UNSURE" = mapping.layout;
  if (layout === "UNSURE") {
    if (answers.layout !== undefined) layout = answers.layout;
    else {
      ask(run, {
        id: "LAYOUT",
        kind: "LAYOUT",
        field: "layout",
        message: "How is the file laid out?",
        options: LAYOUT_OPTIONS,
      }, run.rows.length);
    }
  }
  // Until the layout is known only customers are staged.
  const effective: StageLayout = layout === "UNSURE" ? "CUSTOMERS_ONLY" : layout;

  const continuation = continuationRows(run, effective);
  const staged = stageCustomers(
    run,
    run.rows.filter((row) => !continuation.has(row.rowNumber) && run.changes.exclusions?.get(row.rowNumber) !== "ROW"),
    rowPledgeNumbers(run, effective),
  );
  const { pledges: pledgeDrafts, unplaced: unplacedDrafts } =
    effective === "CUSTOMERS_ONLY"
      ? { pledges: [], unplaced: [] }
      : stagePledges(run, effective, staged.customerByRow, continuation, staged.openLines);

  // Every item is built: settle the item types (a line's type can be a new type another line names).
  const itemTypes = settleItemTypes(run);

  for (const customer of staged.customers) validateCustomer(customer);
  for (const pledge of pledgeDrafts) validatePledge(pledge);
  for (const { item } of unplacedDrafts) validateItem(item);

  addTables(run, itemTypes);

  const customers: StagedCustomer[] = staged.customers.map((customer) => ({
    rowRef: customer.rowRef,
    customerRef: customer.customerRef,
    rowNumbers: customer.rowNumbers,
    data: customer.data,
    raw: customer.raw,
    link: customer.link,
    issues: customer.issues,
    ...(customer.notice === undefined ? {} : { notice: customer.notice }),
  }));
  const pledges = pledgeDrafts.map(toStagedPledge);
  const unplacedItems: StagedUnplacedItem[] = unplacedDrafts.map(({ item, pledgeRef, candidates }) => ({
    rowRef: item.rowRef,
    rowNumber: item.rowNumber,
    pledgeRef,
    data: item.data,
    raw: item.raw,
    issues: item.issues,
    candidates,
    ...(item.ownType ? { ownType: true as const } : {}),
  }));
  const openQuestions = [...run.questions.values()];
  const notices = [...run.notices.values()].map((notice) => ({ ...notice, message: noticeMessage(notice) }));

  const issues: ImportIssue[] = [
    ...customers.flatMap((customer) => customer.issues),
    ...pledges.flatMap((pledge) => [...pledge.issues, ...pledge.items.flatMap((item) => item.issues)]),
    ...unplacedItems.flatMap((item) => item.issues),
  ];
  const rowQuestions = issues.filter((issue) => issue.kind === "question").length;
  const decisions = openQuestions.reduce((sum, question) => sum + question.decisions, 0) + rowQuestions;

  return {
    layout,
    customers,
    pledges,
    unplacedItems,
    newItemTypes: itemTypes.newItemTypes,
    itemTypeLines: itemTypes.lines,
    itemTypeList: itemTypes.list,
    openQuestions,
    notices,
    counts: {
      rows: run.rows.length,
      customers: customers.length,
      customersLinked: customers.filter((customer) => customer.link !== null).length,
      pledges: pledges.length,
      items: pledges.reduce((sum, pledge) => sum + pledge.items.length, 0),
      unplacedItems: unplacedItems.length,
      errors: issues.filter((issue) => issue.kind === "error").length,
      fileQuestions: openQuestions.length,
      itemTypeDecisions: itemTypes.lines.filter((line) => line.needsType).length,
      rowQuestions,
      needsCheck: issues.filter((issue) => issue.kind === "check").length,
      steps: openQuestions.length + rowQuestions,
      decisions,
      notices: notices.length,
    },
    totalQuestions: decisions,
  };
}
