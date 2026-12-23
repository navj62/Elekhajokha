// What Import.staged keeps after finish and after undo (lib/import/commit/strippedStaged.ts).
// Undo also empties newItemTypes. No file text of the import is left after either.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { strippedStaged, undoneStaged } from "../../lib/import/commit/strippedStaged";
import type { StoredStaged } from "../../lib/import/review/restage";

const staged = {
  source: { headers: ["Name", "Item"], headerRowNumber: 1, rowCount: 2, skipped: { blank: 0, total: 0, note: 0, repeatedHeader: 0 } },
  stage: {
    layout: "ROW_PER_PLEDGE",
    openQuestions: [{ id: "ITEM_SETUP", kind: "ITEM_SETUP", field: "item.itemType", message: "…", rowCount: 1, decisions: 1 }],
    notices: [{ kind: "SEVERAL_ITEMS", message: "…", rowNumbers: [3] }],
    counts: { pledges: 2 },
    blockers: { blocked: true, errors: 0, checks: 0, openSteps: 1, unplacedItems: 0 },
    newItemTypes: ["Kamarbandh"],
    excludedRows: 0,
    itemTypeLines: [{ key: "zanjeer anklet", text: "Zanjeer Payal" }],
    itemTypeList: [{ label: "Anklet", source: "STANDARD" }],
  },
} as unknown as StoredStaged;

describe("strippedStaged", () => {
  it("drops questions, notices and the Item types step's lines and list; keeps the numbers", () => {
    const kept = strippedStaged(staged);
    expect(JSON.stringify(kept)).not.toContain("Payal");
    expect(kept?.stage).toMatchObject({ openQuestions: [], notices: [], itemTypeLines: [], itemTypeList: [], counts: { pledges: 2 } });
    expect(kept?.source).toEqual(staged.source);
    expect(strippedStaged(null)).toBeNull();
    expect(strippedStaged({ ...staged, stage: null })).toEqual({ source: staged.source, stage: null });
  });

  it("undo's version also empties the new item types; finish's keeps them", () => {
    expect(undoneStaged(staged)?.stage).toMatchObject({ newItemTypes: [], itemTypeLines: [], counts: { pledges: 2 } });
    expect(strippedStaged(staged)?.stage?.newItemTypes).toEqual(["Kamarbandh"]);
    expect(undoneStaged(null)).toBeNull();
    expect(undoneStaged({ ...staged, stage: null })).toEqual({ source: staged.source, stage: null });
  });

  it("finish writes the one, undo the other", () => {
    const store = readFileSync(path.resolve(__dirname, "../../lib/import/commit/store.ts"), "utf8");
    const finish = store.slice(store.indexOf("async function finish("), store.indexOf("async function committedReply("));
    const undo = store.slice(store.indexOf("async function undoOnce("));
    expect(finish).toContain("staged: storedStaged(strippedStaged(");
    expect(undo).toContain("staged: storedStaged(undoneStaged(");
  });
});
