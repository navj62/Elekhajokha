// getImportBlockers: what keeps a staged import from being committed.
// Each blocker is tested on its own (results built from a real stageImport run,
// with the other blockers removed by hand), and the all-clear case.

import { describe, expect, it } from "vitest";
import { type StageResult, getImportBlockers, samePersonRegionSubject } from "../../../lib/import/stage";
import { FULL_HEADERS, FULL_MAPPING, fullRow, mapping, stage, table } from "./helpers";

const perItem = mapping("ROW_PER_ITEM", FULL_MAPPING);
const clean = () => stage(table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Suresh Patel", Item: "Chain" })]), perItem);
const NONE = { errors: 0, checks: 0, openSteps: 0, unplacedItems: 0 };

/** A copy of a real result without the issues of the given kinds (everything else untouched). */
function without(result: StageResult, kinds: readonly string[]): StageResult {
  const keep = <T extends { issues: { kind: string }[] }>(x: T): T => ({ ...x, issues: x.issues.filter((i) => !kinds.includes(i.kind)) });
  return {
    ...result,
    customers: result.customers.map(keep),
    pledges: result.pledges.map((p) => ({ ...keep(p), items: p.items.map(keep) })),
    unplacedItems: result.unplacedItems.map(keep),
  };
}

describe("getImportBlockers", () => {
  it("all clear: not blocked", () => {
    expect(getImportBlockers(clean())).toEqual({ blocked: false, ...NONE });
  });

  it("an error alone blocks", () => {
    const r = stage(table(FULL_HEADERS, [fullRow({ Rate: "0" }), fullRow({ No: "A-102", Name: "Suresh Patel" })]), perItem);
    expect(getImportBlockers(r)).toEqual({ blocked: true, ...NONE, errors: 1 });
  });

  it("a 'Needs your check' issue alone blocks", () => {
    const open = stage(table(FULL_HEADERS, [fullRow(), fullRow({ Town: "Sanawad", Item: "Chain" })]), perItem);
    expect(open.counts.needsCheck).toBe(1);
    // The line it belongs to is removed by hand, so only the check is left.
    expect(getImportBlockers({ ...open, openQuestions: [] })).toEqual({ blocked: true, ...NONE, checks: 1 });
  });

  it("an open file-wide question alone blocks", () => {
    const noRate = mapping("ROW_PER_ITEM", { ...FULL_MAPPING, "pledge.interestRate": null });
    const r = stage(table(FULL_HEADERS, [fullRow(), fullRow({ No: "A-102", Name: "Suresh Patel" })]), noRate);
    expect(r.openQuestions.map((q) => q.id)).toEqual(["MISSING_RATE"]);
    expect(getImportBlockers(r)).toEqual({ blocked: true, ...NONE, openSteps: 1 });
  });

  it("an open review-table line alone blocks", () => {
    const existing = [{ id: "x1", nameKey: "ramesh barde", region: "Khargone" }];
    const r = stage(table(FULL_HEADERS, [fullRow()]), perItem, {}, { existingCustomers: existing });
    expect(r.openQuestions.map((q) => q.id)).toEqual(["DUPLICATE_PEOPLE"]);
    expect(getImportBlockers(r)).toEqual({ blocked: true, ...NONE, openSteps: 1 });
  });

  it("a row question alone blocks", () => {
    const base = clean();
    const withQuestion: StageResult = {
      ...base,
      pledges: base.pledges.map((p, i) =>
        i === 0 ? { ...p, issues: [{ rowRef: p.rowRef, field: "pledgeDate", kind: "question", message: "Which date order?" }] } : p,
      ),
    };
    expect(getImportBlockers(withQuestion)).toEqual({ blocked: true, ...NONE, openSteps: 1 });
  });

  it("an unplaced item alone blocks", () => {
    const rows = [
      fullRow({ No: "A-101" }),
      fullRow({ No: "A-101", Name: "Suresh Patel" }),
      fullRow({ No: "A-102", Name: "Lata Kushwaha" }),
      fullRow({ No: "A-101", Name: null, Town: null, Address: null, Item: "Chain" }),
    ];
    const r = stage(table(FULL_HEADERS, rows), perItem);
    expect(r.unplacedItems).toHaveLength(1);
    // Its own error is removed by hand: the item is still unplaced, so the import is still blocked.
    const b = getImportBlockers(without(r, ["error"]));
    expect(b).toEqual({ blocked: true, ...NONE, unplacedItems: 1 });
    expect(getImportBlockers(r)).toMatchObject({ blocked: true, unplacedItems: 1 });
  });

  it("answering the line clears the check and the step together", () => {
    const t = table(FULL_HEADERS, [fullRow(), fullRow({ Town: "Sanawad", Item: "Chain" })]);
    expect(getImportBlockers(stage(t, perItem))).toMatchObject({ blocked: true, checks: 1, openSteps: 1 });
    expect(getImportBlockers(stage(t, perItem, { samePerson: { [samePersonRegionSubject(2)]: true } }))).toEqual({ blocked: false, ...NONE });
  });
});
