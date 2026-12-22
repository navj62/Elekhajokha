import { describe, it, expect } from "vitest";
import { normalizeItemTypeLabel } from "@/lib/normalizeItemTypeLabel";

describe("normalizeItemTypeLabel", () => {
  describe("title-case — the three canonical inputs all round-trip to the same label", () => {
    it("lowercases and capitalises 'gold  ring' (extra space)", () => {
      expect(normalizeItemTypeLabel("gold  ring")).toBe("Gold Ring");
    });

    it("lowercases and capitalises 'GOLD RING' (all-caps)", () => {
      expect(normalizeItemTypeLabel("GOLD RING")).toBe("Gold Ring");
    });

    it("leaves 'Gold Ring' unchanged", () => {
      expect(normalizeItemTypeLabel("Gold Ring")).toBe("Gold Ring");
    });

    it("lowercases interior letters of a word — 'RING' → 'Ring', not 'RiNG'", () => {
      expect(normalizeItemTypeLabel("RING")).toBe("Ring");
    });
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
  });

  describe("multi-word inputs", () => {
    it("capitalises every word", () => {
      expect(normalizeItemTypeLabel("gold coin ring")).toBe("Gold Coin Ring");
    });

    it("handles all-caps multi-word", () => {
      expect(normalizeItemTypeLabel("KAMARBANDH CHAIN")).toBe("Kamarbandh Chain");
    });

    it("handles mixed-case multi-word", () => {
      expect(normalizeItemTypeLabel("kaMARBANDH cHaIn")).toBe("Kamarbandh Chain");
    });
  });

  describe("single-word inputs", () => {
    it("capitalises 'ring'", () => {
      expect(normalizeItemTypeLabel("ring")).toBe("Ring");
    });

    it("title-cases 'NECKLACE'", () => {
      expect(normalizeItemTypeLabel("NECKLACE")).toBe("Necklace");
    });

    it("leaves 'Ring' unchanged", () => {
      expect(normalizeItemTypeLabel("Ring")).toBe("Ring");
    });
  });

  describe("idempotency — normalising a normalised label is a no-op", () => {
    const labels = ["Ring", "Gold Ring", "Bangle Set", "Kamarbandh Chain"];
    for (const label of labels) {
      it(`normalizeItemTypeLabel("${label}") === "${label}"`, () => {
        expect(normalizeItemTypeLabel(label)).toBe(label);
      });
    }
  });
});
