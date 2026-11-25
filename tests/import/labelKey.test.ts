// The one comparison of item type labels, used by staging, the catalogue
// lookup and the commit. Pure.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findLabel, labelKey } from "../../lib/import/stage/itemType";

describe("labelKey", () => {
  it.each([
    ["a precomposed Hindi letter", "कड़ी", "कड़ी"],
    ["inner spaces", "Nath  Set", "Nath Set"],
    ["spaces at the ends and a tab", " Nath\tSet ", "Nath Set"],
    ["case", "NATH set", "Nath Set"],
  ])("ignores %s", (_name, a, b) => {
    expect(a).not.toBe(b);
    expect(labelKey(a)).toBe(labelKey(b));
    expect(findLabel(a, [{ id: "t", label: b, isDefault: false }])).toBe(b);
  });

  it("keeps different labels apart", () => {
    expect(labelKey("Nath Set")).not.toBe(labelKey("NathSet"));
    expect(labelKey("कड़ी")).not.toBe(labelKey("कडी"));
  });
});

it("the commit has no label comparison of its own", () => {
  const source = readFileSync(path.resolve(__dirname, "../../lib/import/commit/store.ts"), "utf8");
  expect(source).not.toMatch(/label[^\n]*\.toLowerCase\(\)|toLowerCase\(\)[^\n]*label/);
});
