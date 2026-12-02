// Imports already in review before the Item types step (owner decision A2,
// 2026-12-02): their stored answers and row edits load as they are. The
// answer format did not change (MAP = existing type, CREATE = new type,
// keyed by the item text). A row edit of the item type is now the row's own
// type, read against the shared list: an old edit that is not in it is an
// error on that row. Pure.

import { describe, expect, it } from "vitest";
import type { FieldKey } from "../../../lib/import/ai/fields";
import type { CellValue } from "../../../lib/import/parse";
import { type FileAnswers, getImportBlockers, stageImport } from "../../../lib/import/stage";
import { OWN_TYPE_GONE } from "../../../lib/import/stage/itemTypes";
import { CATALOGUE, FULL_HEADERS, FULL_MAPPING, NOW, fullRow, mapping, table } from "./helpers";

/** Answers exactly as the Item setup table stored them (JSON from Import.fileAnswers). */
const STORED: FileAnswers = JSON.parse(
  JSON.stringify({
    itemTypes: { tops: { action: "MAP", label: "Earrings" }, kamarbandh: { action: "CREATE", label: "Kamarbandh" } },
    metalByType: { kamarbandh: "SILVER", tops: "GOLD" },
    purity: { mode: "DEFAULT", gold: "91.6", silver: "80" },
  }),
) as FileAnswers;

const m = mapping("ROW_PER_PLEDGE", { ...FULL_MAPPING, "item.metalType": null, "item.purity": null });
const t = table(FULL_HEADERS, [
  fullRow({ No: "1", Item: "Tops jodi" }),
  fullRow({ No: "2", Item: "Kamarbandh" }),
  fullRow({ No: "3", Item: "Sone chain" }),
  fullRow({ No: "4", Item: "Sone chain" }),
  fullRow({ No: "5", Item: "Sone chain" }),
]);
/** Row edits of the item type as the old preview stored them: a catalogue label, a typed name, a blank. */
const edits = (byRow: Record<number, string | null>) =>
  new Map(Object.entries(byRow).map(([row, value]) => [Number(row), { "item.itemType": value } as Partial<Record<FieldKey, CellValue>>]));

describe("an import saved under the old answer format", () => {
  it("loads: its lines are decided as answered, nothing is asked again", () => {
    const r = stageImport({ table: t, merges: [], mapping: m, answers: STORED, context: { itemTypes: CATALOGUE, existingCustomers: [] }, now: NOW });
    expect(r.itemTypeLines.map((line) => [line.key, line.decided, line.labels])).toEqual([
      ["tops", "MAP", ["Earrings"]],
      ["kamarbandh", "CREATE", ["Kamarbandh"]],
      ["chain", "AUTO", ["Chain"]],
    ]);
    expect(r.newItemTypes).toEqual(["Kamarbandh"]);
    expect(r.openQuestions.map((q) => q.id)).toEqual([]);
    expect(getImportBlockers(r).blocked).toBe(false);
  });

  it("its row edits of the item type: a type in the list is the row's own type; one that is not is an error on that row", () => {
    const r = stageImport({
      table: t,
      merges: [],
      mapping: m,
      answers: STORED,
      context: { itemTypes: CATALOGUE, existingCustomers: [] },
      rowChanges: { overrides: edits({ 4: "Ring", 5: "kamarbandh", 6: "Payal" }) },
      now: NOW,
    });
    const chainItems = r.pledges.slice(2).map((p) => p.items[0]);
    expect(chainItems.map((item) => [item?.data.itemType, item?.ownType, item?.issues.map((issue) => issue.message)])).toEqual([
      ["Ring", true, []],
      ["Kamarbandh", true, []],
      [undefined, true, [OWN_TYPE_GONE]],
    ]);
    // The item name is the file's text, not the edited type (owner decision A10).
    expect(chainItems.map((item) => item?.data.itemName)).toEqual(["Sone chain", "Sone chain", "Sone chain"]);
    expect(getImportBlockers(r).errors).toBe(1);
  });

  it("a row edit that blanked the type is no choice: the row follows its line", () => {
    const r = stageImport({
      table: t,
      merges: [],
      mapping: m,
      answers: STORED,
      context: { itemTypes: CATALOGUE, existingCustomers: [] },
      rowChanges: { overrides: edits({ 4: null }) },
      now: NOW,
    });
    expect(r.pledges[2]?.items[0]?.data.itemType).toBe("Chain");
    expect(r.pledges[2]?.items[0]?.ownType).toBeUndefined();
  });
});
