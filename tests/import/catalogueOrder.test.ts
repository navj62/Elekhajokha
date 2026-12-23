// Staging and the commit read the shop's item types in one order (lib/import/catalogueOrder.ts),
// so a name the list writes twice gives the same type in both.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CATALOGUE_ORDER } from "../../lib/import/catalogueOrder";

const source = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

/** Every pledgeItemType.findMany call of a file, as written. */
function catalogueReads(text: string): string[] {
  const reads: string[] = [];
  for (let at = text.indexOf("pledgeItemType.findMany({"); at !== -1; at = text.indexOf("pledgeItemType.findMany({", at + 1)) {
    reads.push(text.slice(at, text.indexOf("})", at) + 2));
  }
  return reads;
}

describe("the catalogue order", () => {
  it("is standard first, then oldest, then id", () => {
    expect(CATALOGUE_ORDER).toEqual([{ isDefault: "desc" }, { createdAt: "asc" }, { id: "asc" }]);
  });

  it("staging's catalogue read and the commit's use the shared constant and no order of their own", () => {
    const staging = catalogueReads(source("lib/import/review/store.ts")).filter((read) => read.includes("isDefault: true"));
    const commit = catalogueReads(source("lib/import/commit/store.ts")).filter((read) => read.includes("isDefault: true"));
    expect(staging).toHaveLength(1);
    expect(commit).toHaveLength(1);
    for (const read of [...staging, ...commit]) {
      expect(read).toContain("orderBy: [...CATALOGUE_ORDER]");
      expect(read).not.toMatch(/orderBy:\s*\[\s*\{/);
    }
  });
});
