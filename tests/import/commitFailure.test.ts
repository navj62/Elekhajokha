// What a stopped commit stores in Import.error and shows the owner. Pure.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { CommitDataError } from "../../lib/import/commit/build";
import { CommitFailure, FAILURE_MESSAGE, failureCodeOf, failureMessageOf } from "../../lib/import/commit/store";

describe("failure messages", () => {
  it("a deleted item type is named, with the two ways out; never 'try again'", () => {
    const failure = new CommitFailure("ITEM_TYPE_GONE", { itemTypes: ["Kamarbandh"] });
    expect(failureCodeOf(failure)).toBe("ITEM_TYPE_GONE");
    expect(failureMessageOf(failure)).toBe('The item type "Kamarbandh" was deleted. Re-create this item type, or undo the import.');
    expect(FAILURE_MESSAGE.ITEM_TYPE_GONE).not.toMatch(/try again/i);
  });

  it("several deleted item types are all named in one message", () => {
    const message = (itemTypes: string[]) => failureMessageOf(new CommitFailure("ITEM_TYPE_GONE", { itemTypes }));
    expect(message(["Kamarbandh", "Nath"])).toBe('The item types "Kamarbandh" and "Nath" were deleted. Re-create these item types, or undo the import.');
    expect(message(["Kamarbandh", "Nath", "कड़ी"])).toBe('The item types "Kamarbandh", "Nath" and "कड़ी" were deleted. Re-create these item types, or undo the import.');
    expect(message([])).toBe(FAILURE_MESSAGE.ITEM_TYPE_GONE);
  });

  it("the label is not in the error's own message, so a log of it carries only the code", () => {
    expect(new CommitFailure("ITEM_TYPE_GONE", { itemTypes: ["Kamarbandh"] }).message).toBe("ITEM_TYPE_GONE");
  });

  it("a deleted linked customer is named by file row, with the one way out; never 'try again'", () => {
    expect(failureMessageOf(new CommitFailure("LINKED_CUSTOMER_GONE", { row: 5 }))).toBe(
      "A customer this import links to (file row 5) was deleted. Undo this import, then import the file again.",
    );
    expect(FAILURE_MESSAGE.LINKED_CUSTOMER_GONE).toBe("A customer this import links to was deleted. Undo this import, then import the file again.");
  });

  it("every other failure keeps its fixed message", () => {
    expect(failureMessageOf(new CommitFailure("LINKED_CUSTOMER_GONE"))).toBe(FAILURE_MESSAGE.LINKED_CUSTOMER_GONE);
    expect(failureMessageOf(new CommitDataError("PLEDGE"))).toBe(FAILURE_MESSAGE.ROW_INVALID);
    expect(failureMessageOf({ code: "P2028" })).toBe(FAILURE_MESSAGE.TIMEOUT);
    expect(failureMessageOf({ code: "P2003" })).toBe(FAILURE_MESSAGE.LINKED_CUSTOMER_GONE);
    expect(failureMessageOf(new Error("anything"))).toBe(FAILURE_MESSAGE.UNEXPECTED);
  });
});
