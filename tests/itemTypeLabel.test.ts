import { describe, it, expect } from "vitest";
import { itemTypeLabelKey, normalizeItemTypeLabel } from "@/lib/normalizeItemTypeLabel";

describe("normalizeItemTypeLabel", () => {
  describe("keeps the owner's spelling", () => {
    const kept = ["22K Ring", "SBI", "gold ring", "GOLD RING", "kaMARBANDH cHaIn", "Ring", "Bangle Set"];
    for (const label of kept) {
      it(`leaves "${label}" as typed`, () => {
        expect(normalizeItemTypeLabel(label)).toBe(label);
      });
    }
  });

  describe("whitespace handling", () => {
    it("trims leading and trailing spaces", () => {
      expect(normalizeItemTypeLabel("  Anklet  ")).toBe("Anklet");
    });

    it("collapses multiple inner spaces to one", () => {
      expect(normalizeItemTypeLabel("Bangle   Set")).toBe("Bangle Set");
    });

    it("collapses tabs and newlines too", () => {
      expect(normalizeItemTypeLabel("Bangle\t\nSet")).toBe("Bangle Set");
    });

    it("tidies spacing without touching case", () => {
      expect(normalizeItemTypeLabel("  22K   Ring ")).toBe("22K Ring");
    });

    it("returns an empty string for whitespace only", () => {
      expect(normalizeItemTypeLabel(" \t ")).toBe("");
    });
  });

  describe("idempotency — normalising a normalised label is a no-op", () => {
    for (const label of ["Ring", "22K Ring", "SBI", "Bangle Set"]) {
      it(`normalizeItemTypeLabel("${label}") === "${label}"`, () => {
        expect(normalizeItemTypeLabel(normalizeItemTypeLabel(label))).toBe(label);
      });
    }
  });
});

describe("itemTypeLabelKey — duplicate detection", () => {
  it("treats labels differing only in case as the same", () => {
    expect(itemTypeLabelKey("Ring")).toBe(itemTypeLabelKey("ring"));
    expect(itemTypeLabelKey("SBI")).toBe(itemTypeLabelKey("sbi"));
    expect(itemTypeLabelKey("22K Ring")).toBe(itemTypeLabelKey("22k RING"));
  });

  it("treats labels differing only in spacing as the same", () => {
    expect(itemTypeLabelKey("Bangle Set")).toBe(itemTypeLabelKey("  Bangle   Set "));
  });

  it("matches a saved label with irregular spacing", () => {
    expect(itemTypeLabelKey("Bangle  Set")).toBe(itemTypeLabelKey("bangle set"));
  });

  it("keeps genuinely different labels apart", () => {
    expect(itemTypeLabelKey("Ring")).not.toBe(itemTypeLabelKey("Rings"));
    expect(itemTypeLabelKey("22K Ring")).not.toBe(itemTypeLabelKey("18K Ring"));
    expect(itemTypeLabelKey("BangleSet")).not.toBe(itemTypeLabelKey("Bangle Set"));
  });
});
