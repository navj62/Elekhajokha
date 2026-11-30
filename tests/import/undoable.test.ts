import { describe, expect, it } from "vitest";
import { undoableImportIds } from "../../lib/import/review/undoable";

const at = (day: number) => new Date(Date.UTC(2026, 10, day));

describe("undoableImportIds", () => {
  it("the latest COMMITTED import by first record", () => {
    const result = undoableImportIds(
      [
        { id: "a", status: "COMMITTED" },
        { id: "b", status: "COMMITTED" },
      ],
      new Map([
        ["a", at(1)],
        ["b", at(2)],
      ]),
    );
    expect([...result]).toEqual(["b"]);
  });

  it("UNDONE and DISCARDED imports are ignored", () => {
    const result = undoableImportIds(
      [
        { id: "a", status: "COMMITTED" },
        { id: "b", status: "UNDONE" },
        { id: "c", status: "DISCARDED" },
      ],
      new Map([
        ["a", at(1)],
        ["b", at(2)],
        ["c", at(3)],
      ]),
    );
    expect([...result]).toEqual(["a"]);
  });

  it("another COMMITTING or FAILED import blocks every other import", () => {
    expect(undoableImportIds([{ id: "a", status: "COMMITTED" }, { id: "b", status: "COMMITTING" }], new Map([["a", at(1)]])).size).toBe(0);
    expect([...undoableImportIds([{ id: "a", status: "COMMITTED" }, { id: "b", status: "FAILED" }], new Map([["a", at(1)]]))]).toEqual(["b"]);
  });

  it("an import with no record is never newer, and can be undone itself when FAILED", () => {
    const result = undoableImportIds(
      [
        { id: "a", status: "COMMITTED" },
        { id: "b", status: "IN_REVIEW" },
      ],
      new Map([["a", at(1)]]),
    );
    expect([...result]).toEqual(["a"]);
    expect([...undoableImportIds([{ id: "f", status: "FAILED" }], new Map())]).toEqual(["f"]);
  });

  it("open statuses are never undoable", () => {
    for (const status of ["UPLOADED", "MAPPED", "IN_REVIEW", "COMMITTING", "UNDONE", "DISCARDED"]) {
      expect(undoableImportIds([{ id: "x", status }], new Map()).size).toBe(0);
    }
  });
});
