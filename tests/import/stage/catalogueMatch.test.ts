// Twin types (owner decision A7, 2026-12-02): when two catalogue types fit an
// item text equally and the metal cannot decide, the one spelled like the
// text wins; otherwise nothing is guessed and the line stays open. Pure.

import { describe, expect, it } from "vitest";
import { catalogueMatch, matchCatalogue, suggestType } from "../../../lib/import/stage";
import { CATALOGUE } from "./helpers";

const withPayal = [...CATALOGUE, { id: "c-payal", label: "Payal", isDefault: false }];

describe("catalogueMatch", () => {
  it("the standard catalogue has no ties: same answers as before", () => {
    for (const text of ["chain", "Payal (N)", "चांदी पायल जोड़ी १", "बाली", "Bangle  set", "Ring"]) {
      const match = catalogueMatch(text, CATALOGUE);
      expect(match !== null && "label" in match, text).toBe(true);
    }
    expect(catalogueMatch("Hasli (RS)", CATALOGUE)).toBeNull();
  });

  it("a shop type that means the same as a standard one: the one spelled like the text wins", () => {
    expect(catalogueMatch("payal", withPayal)).toEqual({ label: "Payal" });
    expect(catalogueMatch("(N) PAYAL jodi", withPayal)).toEqual({ label: "Payal" });
    expect(catalogueMatch("anklet", withPayal)).toEqual({ label: "Anklet" });
  });

  it("neither spelled like the text: a tie, nothing chosen", () => {
    expect(catalogueMatch("पायल", withPayal)).toEqual({ tie: ["Anklet", "Payal"] });
    expect(catalogueMatch("Payel", withPayal)).toEqual({ tie: ["Anklet", "Payal"] });
    expect(matchCatalogue("पायल", withPayal)).toBeNull();
  });

  it("the order of the catalogue does not change the answer", () => {
    const reversed = [...withPayal].reverse();
    for (const text of ["payal", "पायल", "anklet"]) expect(catalogueMatch(text, reversed)).toEqual(catalogueMatch(text, withPayal));
  });

  it("the metal rule is unchanged: Gold Chain / Silver Chain by metal, Chain without", () => {
    const chains = [...CATALOGUE, ...["Gold Chain", "Silver Chain"].map((label, i) => ({ id: `m${i}`, label, isDefault: false }))];
    expect(catalogueMatch("चैन", chains, "GOLD")).toEqual({ label: "Gold Chain" });
    expect(catalogueMatch("chain", chains, null)).toEqual({ label: "Chain" });
  });

  it("a name the catalogue holds twice is never a tie", () => {
    const twice = [...CATALOGUE, { id: "c1", label: "Nath Set", isDefault: false }, { id: "c2", label: "nath  set", isDefault: false }];
    expect(catalogueMatch("nath set", twice)).toEqual({ label: "Nath Set" });
  });
});

describe("suggestType on a tie", () => {
  it("no suggestion when two types fit equally; the standard hints are unchanged", () => {
    expect(suggestType("लेडीज पायल", withPayal)).toBeNull();
    expect(suggestType("ladies payal", withPayal)).toBeNull();
    expect(suggestType("सोना लेडीज अंगूठी १", withPayal)).toBe("Ring");
    expect(suggestType("Tops", withPayal)).toBe("Earrings");
  });
});
