// lib/import/ui/stageSummary.ts
//
// The summary the page keeps after a change, taken from the change's reply.
// Replies carry the shared item type list (D3) but never the Item types step's
// lines (up to 2,000; read on their own). Dropping the list here left the
// Preview's row sheet with an empty type picker after any change. Pure.

import type { StageResponse, StageSummary } from "./types";

export function summaryOf(reply: StageResponse): StageSummary {
  return {
    layout: reply.layout,
    openQuestions: reply.openQuestions,
    notices: reply.notices,
    counts: reply.counts,
    blockers: reply.blockers,
    newItemTypes: reply.newItemTypes,
    excludedRows: reply.excludedRows,
    ...(reply.itemTypeList === undefined ? {} : { itemTypeList: reply.itemTypeList }),
  };
}
