// The Item types step's unsaved choices in this tab's sessionStorage (owner
// decision O1, 2026-12-23): restore at the same revision, drop at another,
// survive a broken storage, keep keys named like Object.prototype properties,
// and change only after a successful Save, Discard, import start or undo.

import { describe, expect, it } from "vitest";
import type { ApiResult } from "../../../lib/import/ui/api";
import {
  DRAFT_TEXTS,
  type DraftStorage,
  clearStoredDrafts,
  draftsAreStored,
  readStoredDrafts,
  restoreStoredDrafts,
  settleSave,
  writeStoredDrafts,
} from "../../../lib/import/ui/draftStore";
import { LEAVE_TEXTS } from "../../../lib/import/ui/leaveSheet";
import { type Drafts, EMPTY_DRAFTS, buildItemTypesPatch } from "../../../lib/import/ui/itemTypeDrafts";
import type { ItemTypeLine, StageResponse } from "../../../lib/import/ui/types";

const ID = "imp_1";
const KEY = `importDraft:itemTypes:${ID}`;

function fakeStorage(): DraftStorage & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

const throwing: DraftStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

const drafts: Drafts = {
  types: { kamarbandh: { mode: "NEW", name: "Kamarbandh" }, hasli: { mode: "EXISTING", label: null } },
  metals: { kamarbandh: "GOLD" },
  purity: { "Kamarbandh\u0000GOLD": "91.6" },
};

describe("restore", () => {
  it("same revision: the choices come back, with the restored note; the entry stays", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    expect(restoreStoredDrafts(storage, ID, 5)).toEqual({ drafts, note: "restored" });
    expect(storage.items.has(KEY)).toBe(true);
    expect(DRAFT_TEXTS.restored).toBe("Unsaved choices restored.");
  });

  it("another tab changed the import (stored at 5, lines read at 6): dropped, with the cleared note", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    expect(restoreStoredDrafts(storage, ID, 6)).toEqual({ drafts: null, note: "cleared" });
    expect(storage.items.has(KEY)).toBe(false);
    expect(DRAFT_TEXTS.cleared).toBe("Your unsaved choices were cleared because the import changed.");
    // Asked again (StrictMode's second run, or the next visit): nothing left, nothing to say.
    expect(restoreStoredDrafts(storage, ID, 6)).toEqual({ drafts: null, note: null });
  });

  it("reading never writes or removes", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    const before = new Map(storage.items);
    expect(readStoredDrafts(storage, ID, 6)).toEqual({ kind: "stale" });
    expect(readStoredDrafts(storage, ID, 5)).toMatchObject({ kind: "restored" });
    expect(storage.items).toEqual(before);
  });

  it("an unreadable entry is dropped without a word; another import's entry is not touched", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, "imp_2", 1, drafts);
    for (const bad of ["{not json", "[]", JSON.stringify({ v: 1, revision: 5, types: { a: { mode: "EXISTING", label: 3 } }, metals: {}, purity: {} }), JSON.stringify({ v: 1, revision: 5, types: {}, metals: { a: "COPPER" }, purity: {} }), JSON.stringify({ v: 9, revision: 5, types: {}, metals: {}, purity: {} })]) {
      storage.items.set(KEY, bad);
      expect(restoreStoredDrafts(storage, ID, 5)).toEqual({ drafts: null, note: null });
      expect(storage.items.has(KEY)).toBe(false);
    }
    expect(storage.items.has("importDraft:itemTypes:imp_2")).toBe(true);
  });

  it("a storage that throws, or none: the step works as without it", () => {
    expect(restoreStoredDrafts(throwing, ID, 5)).toEqual({ drafts: null, note: null });
    expect(() => writeStoredDrafts(throwing, ID, 5, drafts)).not.toThrow();
    expect(() => clearStoredDrafts(throwing, ID)).not.toThrow();
    expect(restoreStoredDrafts(null, ID, 5)).toEqual({ drafts: null, note: null });
  });

  it("keys named like Object.prototype properties are stored and read back as their own", () => {
    const storage = fakeStorage();
    const odd: Drafts = JSON.parse(
      '{"types":{"constructor":{"mode":"EXISTING","label":"Ring"},"__proto__":{"mode":"NEW","name":"X"}},"metals":{"tostring":"SILVER"},"purity":{}}',
    );
    writeStoredDrafts(storage, ID, 2, odd);
    const back = restoreStoredDrafts(storage, ID, 2).drafts;
    expect(Object.keys(back?.types ?? {})).toEqual(["constructor", "__proto__"]);
    expect(Object.getPrototypeOf(back?.types)).toBe(Object.prototype);
    expect(Object.keys(back?.metals ?? {})).toEqual(["tostring"]);
  });

  it("only choices are stored: line keys and answers, nothing else", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    expect(Object.keys(JSON.parse(storage.items.get(KEY) ?? "{}"))).toEqual(["v", "revision", "types", "metals", "purity"]);
  });

  it("no choices at all removes the entry", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    writeStoredDrafts(storage, ID, 5, EMPTY_DRAFTS);
    expect(storage.items.has(KEY)).toBe(false);
  });
});

describe("after a Save", () => {
  const line = (key: string, over: Partial<ItemTypeLine> = {}): ItemTypeLine => ({
    key,
    text: key,
    cleaned: key,
    otherSpellings: 0,
    rowCount: 1,
    exampleRows: [2],
    decided: null,
    labels: [],
    needsType: true,
    needsMetal: false,
    ownChoices: 0,
    ...over,
  });
  const lines = [line("kamarbandh", { needsMetal: true }), line("hasli")];
  const pairs = [{ itemType: "Kamarbandh", metal: "GOLD" as const }];
  const built = buildItemTypesPatch(lines, drafts, [{ label: "Chain", source: "STANDARD" }], new Set(), pairs, {});
  if (!("patch" in built)) throw new Error("no patch");
  const ok = { ok: true, status: 200, data: { revision: 8 } as StageResponse } satisfies ApiResult<StageResponse>;

  it("succeeded: the saved entries go; the unfinished line stays on screen and stored under the new revision", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 7, drafts);
    const settled = settleSave(storage, ID, drafts, built.patch, ok);
    const left: Drafts = { types: { hasli: { mode: "EXISTING", label: null } }, metals: {}, purity: {} };
    expect(settled).toEqual({ drafts: left, revision: 8 });
    expect(restoreStoredDrafts(storage, ID, 8)).toEqual({ drafts: left, note: "restored" });
  });

  it("failed or 409: nothing is cleared, the stored choices stay as they were", () => {
    for (const reply of [
      { ok: false, status: 409, code: "CONFLICT", message: "", body: {} },
      { ok: false, status: 400, code: "VALIDATION", message: "", body: {} },
      { ok: false, status: 0, code: "NETWORK", message: "", body: {} },
    ] as ApiResult<StageResponse>[]) {
      const storage = fakeStorage();
      writeStoredDrafts(storage, ID, 7, drafts);
      const before = storage.items.get(KEY);
      expect(settleSave(storage, ID, drafts, built.patch, reply)).toBeNull();
      expect(storage.items.get(KEY)).toBe(before);
    }
  });

  it("all saved, nothing unfinished: the entry is removed", () => {
    const finished: Drafts = { ...drafts, types: { kamarbandh: drafts.types.kamarbandh! } };
    const patch = buildItemTypesPatch(lines, finished, [], new Set(), pairs, {});
    if (!("patch" in patch)) throw new Error("no patch");
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 7, finished);
    settleSave(storage, ID, finished, patch.patch, ok);
    expect(storage.items.has(KEY)).toBe(false);
  });
});

describe("the leave sheet", () => {
  const kept = "Your choices are not saved to the import yet. They are kept in this tab until you come back, unless the import changes.";
  const lost = "You have 2 unsaved changes on the Item types step. They are lost if you leave now.";

  it("says they are kept only when the tab holds exactly these choices at this revision", () => {
    const storage = fakeStorage();
    writeStoredDrafts(storage, ID, 5, drafts);
    expect(draftsAreStored(storage, ID, 5, drafts)).toBe(true);
    expect(draftsAreStored(storage, ID, 6, drafts)).toBe(false);
    expect(draftsAreStored(storage, ID, 5, { ...drafts, metals: {} })).toBe(false);
    expect(LEAVE_TEXTS.body({ count: 2, kept: true })).toBe(kept);
  });

  it("says they are lost when tab storage does not work", () => {
    const full: DraftStorage = { ...fakeStorage(), setItem: throwing.setItem };
    for (const storage of [throwing, full, null]) {
      writeStoredDrafts(storage, ID, 5, drafts);
      expect(draftsAreStored(storage, ID, 5, drafts)).toBe(false);
    }
    expect(LEAVE_TEXTS.body({ count: 2, kept: false })).toBe(lost);
    expect(LEAVE_TEXTS.body({ count: 1, kept: false })).toContain("1 unsaved change on");
  });
});
