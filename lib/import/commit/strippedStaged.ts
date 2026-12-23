// lib/import/commit/strippedStaged.ts
//
// What Import.staged keeps once an import is finished with: committed, or
// undone. The numbers of the last staging run stay for the imports list;
// questions, notices and the Item types step's lines and list do not (they
// name rows and hold the file's item texts). Finish writes strippedStaged;
// undo writes undoneStaged, which also drops the names of the new item types
// (undo removes those types, and nothing reads the list afterwards). Pure.

import type { StoredStaged } from "../review/restage";

export function strippedStaged(staged: StoredStaged | null): StoredStaged | null {
  if (staged === null) return null;
  return {
    source: staged.source,
    stage: staged.stage === null ? null : { ...staged.stage, openQuestions: [], notices: [], itemTypeLines: [], itemTypeList: [] },
  };
}

export function undoneStaged(staged: StoredStaged | null): StoredStaged | null {
  const kept = strippedStaged(staged);
  if (kept === null || kept.stage === null) return kept;
  return { ...kept, stage: { ...kept.stage, newItemTypes: [] } };
}
