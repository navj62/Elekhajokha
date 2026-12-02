// The one comparison of item type labels, used by staging, the catalogue
// lookup and the commit. Pure.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findLabel, indexCatalogue, labelKey, typeName } from "../../lib/import/stage/itemType";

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

describe("typeName", () => {
  it("stores a name in one spelling: plain spaces, NFC, single spaces, trimmed; case kept", () => {
    expect(typeName("  Nath\u00a0\u00a0Set\t")).toBe("Nath Set");
    expect(typeName("Nath\u200bSet")).toBe("Nath Set");
    expect(typeName("कड़ी".normalize("NFD"))).toBe("कड़ी".normalize("NFC"));
    expect(typeName("SONE Chain")).toBe("SONE Chain");
    expect(typeName("   ")).toBe("");
  });

  it("labelKey is typeName in lower case", () => {
    for (const label of ["  Nath\u00a0Set ", "कड़ी".normalize("NFD"), "Bangle  SET"]) expect(labelKey(label)).toBe(typeName(label).toLowerCase());
  });
});

describe("indexCatalogue: one type per name, chosen the same way every time", () => {
  const custom = (id: string, label: string) => ({ id, label, isDefault: false });
  const standard = (id: string, label: string) => ({ id, label, isDefault: true });

  it("a name written twice: the standard type wins, else the first in catalogue order", () => {
    const index = indexCatalogue([custom("c1", "Nath  Set"), custom("c2", "nath set"), custom("c3", "Chain"), standard("s1", "Chain")]);
    expect(index.byKey.get("nath set")?.id).toBe("c1");
    expect(index.byKey.get("chain")?.id).toBe("s1");
    expect([...index.duplicates].sort()).toEqual(["chain", "nath set"]);
    expect(index.types.map((type) => type.id)).toEqual(["s1", "c1"]);
    // findLabel gives the same type, whatever the order of the duplicates after the standard one.
    expect(findLabel("NATH SET", [custom("c1", "Nath  Set"), custom("c2", "nath set")])).toBe("Nath  Set");
    expect(findLabel("chain", [custom("c3", "Chain"), standard("s1", "chain")])).toBe("chain");
  });
});

it.each(["lib/import/commit/store.ts", "lib/import/stage/itemTypes.ts", "lib/import/stage/items.ts", "lib/import/ui/itemTypeDrafts.ts", "lib/import/ui/typePicker.ts"])(
  "%s has no label comparison of its own",
  (file) => {
    const source = readFileSync(path.resolve(__dirname, "../..", file), "utf8");
    expect(source).not.toMatch(/(label|name)[^\n]*\.toLowerCase\(\)|toLowerCase\(\)[^\n]*(label|name)/i);
  },
);
