// Answer maps and word tables keyed by text from the file: a key named like an
// Object.prototype property is an ordinary key (lib/import/ownKey.ts).

import { describe, expect, it } from "vitest";
import { ownValue, withOwn } from "../../lib/import/ownKey";
import { AnswersPatchSchema, mergeAnswers } from "../../lib/import/review/schemas";
import type { AnswersPatchBody } from "../../lib/import/ui/bodies";
import { readCompounding, readStatusWord } from "../../lib/import/stage/status";
import { suggestType } from "../../lib/import/stage/itemType";
import type { ItemTypeEntry, ItemTypeLine } from "../../lib/import/stage/types";
import { EMPTY_DRAFTS, buildItemTypesPatch, inFilter, isChanged, shownChoice, unsavedCount } from "../../lib/import/ui/itemTypeDrafts";

const NAMES = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"];

describe("ownValue and withOwn", () => {
  it("read only own keys and store any key as its own", () => {
    for (const name of NAMES) {
      expect(ownValue({}, name)).toBeUndefined();
      const map = withOwn<string>({}, name, "GOLD");
      expect(Object.keys(map)).toEqual([name]);
      expect(ownValue(map, name)).toBe("GOLD");
      expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    }
    expect(ownValue(undefined, "a")).toBeUndefined();
  });
});

describe("word tables", () => {
  it("a status or compounding word, or an item word, named like a prototype property is unknown", () => {
    for (const name of NAMES) {
      expect(readStatusWord(name)).toBeNull();
      expect(readCompounding(name)).toBe(name.toUpperCase());
      expect(suggestType(name, [{ id: "t", label: "Ring", isDefault: true }])).toBeNull();
    }
  });
});

describe("the answers API", () => {
  it("keeps every subject, '__proto__' included, and merges it into the stored answers", () => {
    const body = JSON.parse('{"statusValues":{"__proto__":"SOLD","constructor":"RELEASED"},"metalByType":{"constructor":"GOLD","tostring":"SILVER","proto":"GOLD"}}');
    const parsed = AnswersPatchSchema.parse(body);
    expect(Object.keys(parsed.statusValues ?? {})).toEqual(["__proto__", "constructor"]);
    const merged = mergeAnswers(JSON.parse('{"statusValues":{"__proto__":"ACTIVE","open":"ACTIVE"}}'), parsed);
    const stored = JSON.parse(JSON.stringify(merged)) as { statusValues: Record<string, string>; metalByType: Record<string, string> };
    expect(stored.statusValues).toEqual(JSON.parse('{"__proto__":"SOLD","open":"ACTIVE","constructor":"RELEASED"}'));
    expect(Object.keys(stored.metalByType)).toEqual(["constructor", "tostring", "proto"]);
    // null removes, also for these subjects.
    const removed = mergeAnswers(merged, AnswersPatchSchema.parse(JSON.parse('{"statusValues":{"__proto__":null}}')));
    expect(Object.keys((removed.statusValues as object) ?? {})).toEqual(["open", "constructor"]);
  });

  it("refuses an array where a map of answers belongs", () => {
    expect(AnswersPatchSchema.safeParse({ metalByType: [["constructor", "GOLD"]] }).success).toBe(false);
  });
});

describe("the Item types step's drafts", () => {
  const list: ItemTypeEntry[] = [{ label: "Ring", source: "STANDARD" }];
  const line = (key: string): ItemTypeLine => ({
    key,
    text: key,
    cleaned: key,
    otherSpellings: 0,
    rowCount: 1,
    exampleRows: [2],
    decided: null,
    labels: [],
    needsType: true,
    needsMetal: true,
    ownChoices: 0,
  });
  const lines = ["constructor", "tostring", "proto", "valueOf"].map(line);

  it("a line keyed 'constructor' has no draft until the owner chooses", () => {
    for (const entry of lines) {
      expect(shownChoice(entry, EMPTY_DRAFTS)).toEqual({ choice: null, suggested: false });
      expect(isChanged(entry, EMPTY_DRAFTS)).toBe(false);
      expect(inFilter(entry, EMPTY_DRAFTS, "UNSAVED", list)).toBe(false);
    }
    expect(unsavedCount(lines, EMPTY_DRAFTS, list, [])).toBe(0);
  });

  it("Save sends each such key as its own answer, which the server accepts", () => {
    const drafts = {
      types: Object.fromEntries(lines.map((entry) => [entry.key, { mode: "EXISTING", label: "Ring" } as const])),
      metals: Object.fromEntries(lines.map((entry) => [entry.key, "GOLD" as const])),
      purity: {},
    };
    const built = buildItemTypesPatch(lines, drafts, list, new Set(), [], {});
    if (!("patch" in built)) throw new Error("no patch");
    expect(built.changes).toBe(8);
    const sent = JSON.parse(JSON.stringify(built.patch)) as { itemTypes: object; metalByType: object };
    expect(Object.keys(sent.itemTypes)).toEqual(["constructor", "tostring", "proto", "valueOf"]);
    expect(Object.keys(AnswersPatchSchema.parse(sent).metalByType ?? {})).toEqual(["constructor", "tostring", "proto", "valueOf"]);
  });
});

describe("the answers patch keeps its body type", () => {
  it("a map of answers is typed, not unknown (typecheck)", () => {
    // @ts-expect-error a metal answer map is not a number
    const wrong: AnswersPatchBody["metalByType"] = 5;
    const right: AnswersPatchBody["metalByType"] = { tostring: "GOLD", chain: null };
    expect([wrong, right]).toHaveLength(2);
  });
});
