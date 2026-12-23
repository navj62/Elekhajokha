// The Item types step's unsaved choices: what a line shows, its notes, the
// filters and search, and the one patch a Save sends (owner decisions D1-D6,
// A1-A12). Pure.

import { describe, expect, it } from "vitest";
import { AnswersPatchSchema } from "../../../lib/import/review/schemas";
import type { ItemTypeEntry, ItemTypeLine } from "../../../lib/import/stage/types";
import {
  type Drafts,
  EMPTY_DRAFTS,
  ITEM_TYPE_TEXTS,
  buildItemTypesPatch,
  choiceProblem,
  draftsAfterSave,
  inFilter,
  isEmptyDrafts,
  isUnfinished,
  lineNotes,
  matchesSearch,
  newTypeNames,
  shownChoice,
  typeOptions,
  unsavedCount,
} from "../../../lib/import/ui/itemTypeDrafts";

const LIST: ItemTypeEntry[] = [
  { label: "Chain", source: "STANDARD" },
  { label: "Anklet", source: "STANDARD" },
  { label: "Earrings", source: "STANDARD" },
  { label: "Nath Set", source: "YOURS" },
];

const line = (key: string, over: Partial<ItemTypeLine> = {}): ItemTypeLine => ({
  key,
  text: key,
  cleaned: key,
  otherSpellings: 0,
  rowCount: 2,
  exampleRows: [2, 3],
  decided: null,
  labels: [],
  needsType: true,
  needsMetal: false,
  ownChoices: 0,
  ...over,
});
const drafts = (types: Drafts["types"], over: Partial<Drafts> = {}): Drafts => ({ ...EMPTY_DRAFTS, types, ...over });
const save = (lines: ItemTypeLine[], d: Drafts, seen: string[] = [], list = LIST) => buildItemTypesPatch(lines, d, list, new Set(seen), [], {});

describe("what a line shows", () => {
  it("the owner's draft, else the saved answer, else the suggestion (marked)", () => {
    const open = line("tops", { suggestedType: "Earrings" });
    expect(shownChoice(open, EMPTY_DRAFTS)).toEqual({ choice: { mode: "EXISTING", label: "Earrings" }, suggested: true });
    const saved = line("kamarbandh", { decided: "CREATE", labels: ["Kamarbandh"], name: "Kamarbandh", needsType: false });
    expect(shownChoice(saved, EMPTY_DRAFTS)).toEqual({ choice: { mode: "NEW", name: "Kamarbandh" }, suggested: false });
    const auto = line("chain", { decided: "AUTO", labels: ["Chain"], needsType: false });
    expect(shownChoice(auto, drafts({ chain: { mode: "NEW", name: "Sone Chain" } })).choice).toEqual({ mode: "NEW", name: "Sone Chain" });
  });
});

describe("names (D2, the app's rule)", () => {
  it("empty or over 50 characters is a problem on the line; 50 is fine", () => {
    expect(choiceProblem({ mode: "NEW", name: "   " })).toBe(ITEM_TYPE_TEXTS.nameEmpty);
    expect(choiceProblem({ mode: "NEW", name: "x".repeat(51) })).toBe(ITEM_TYPE_TEXTS.nameTooLong);
    expect(choiceProblem({ mode: "NEW", name: ` ${"x".repeat(50)} ` })).toBeNull();
    expect(choiceProblem({ mode: "EXISTING", label: null })).toBeNull();
  });

  it("a name that is a shop type joins it, shown in the shop's spelling", () => {
    const lines = [line("ki chain tola")];
    expect(lineNotes(lines[0] as ItemTypeLine, lines, drafts({ "ki chain tola": { mode: "NEW", name: "  CHAIN " } }), LIST)).toEqual(["Joins existing type: Chain"]);
    expect(lineNotes(lines[0] as ItemTypeLine, lines, drafts({ "ki chain tola": { mode: "NEW", name: "nath  set" } }), LIST)).toEqual(["Joins existing type: Nath Set"]);
  });

  it("two lines with the same new name (case, spaces, Unicode form) share one type; each line says so", () => {
    const nfd = "कड़ा".normalize("NFD");
    const lines = [line("a"), line("b"), line("c")];
    const d = drafts({ a: { mode: "NEW", name: "कड़ा Set" }, b: { mode: "NEW", name: ` ${nfd}  set` }, c: { mode: "NEW", name: "Other Thing" } });
    expect(lineNotes(lines[0] as ItemTypeLine, lines, d, LIST)).toEqual(["Same new type as 1 other line"]);
    expect(lineNotes(lines[1] as ItemTypeLine, lines, d, LIST)).toEqual(["Same new type as 1 other line"]);
    expect(lineNotes(lines[2] as ItemTypeLine, lines, d, LIST)).toEqual([]);
    expect([...newTypeNames(lines, d, LIST).values()]).toEqual(["कड़ा Set", "Other Thing"]);
  });

  it("renaming a line other lines share: only this line changes, and it says the others keep the name (A6)", () => {
    const shared = { decided: "CREATE" as const, labels: ["Sone Chain"], name: "Sone Chain", needsType: false, sharedWith: 1 };
    const lines = [line("a", shared), line("b", shared)];
    const d = drafts({ a: { mode: "NEW", name: "Gold Chain" } });
    expect(lineNotes(lines[0] as ItemTypeLine, lines, d, LIST)).toEqual(["1 other line uses “Sone Chain”. It keeps that name."]);
    const result = save(lines, d);
    expect(result).toEqual({ patch: { itemTypes: { a: { action: "CREATE", label: "Gold Chain" } } }, changes: 1 });
  });

  it("the shop's list writes the type twice, a tie, rows with their own type: each has its note", () => {
    const lines = [
      line("nath", { decided: "MAP", labels: ["Nath Set"], needsType: false, duplicateInCatalogue: true }),
      line("anklet", { tie: ["Anklet", "Payal"] }),
      line("kada", { ownChoices: 1, rowCount: 3 }),
      line("hasli", { ownChoices: 2, rowCount: 2, needsType: false }),
    ];
    expect(lines.map((entry) => lineNotes(entry, lines, EMPTY_DRAFTS, LIST))).toEqual([
      ["Your list has more than one type named “Nath Set”. This one is used."],
      ["More than one of your types fits this name: Anklet, Payal. Choose one."],
      ["1 row has its own type set in the preview. It keeps it."],
      ["Every row of this name has its own type set in the preview, so this line needs no choice."],
    ]);
  });
});

describe("the shared list in the picker (D3)", () => {
  it("standard types, the shop's types, then this import's new ones, saved and unsaved, each name once", () => {
    const list = [...LIST, { label: "Jhumka", source: "NEW" as const }];
    const lines = [line("a"), line("b")];
    const d = drafts({ a: { mode: "NEW", name: "jhumka" }, b: { mode: "NEW", name: "Bajuband" } });
    expect(typeOptions(list, newTypeNames(lines, d, list)).map((option) => [option.label, option.group])).toEqual([
      ["Chain", "Standard types"],
      ["Anklet", "Standard types"],
      ["Earrings", "Standard types"],
      ["Nath Set", "Your types"],
      ["Jhumka", "New in this import"],
      ["Bajuband", "New in this import"],
    ]);
  });
});

describe("Save", () => {
  it("one patch for every changed line on every page; unchanged and saved lines are not sent", () => {
    const lines = [
      line("a"),
      line("b"),
      line("c", { decided: "MAP", labels: ["Chain"], needsType: false }),
      line("d", { decided: "AUTO", labels: ["Anklet"], needsType: false }),
    ];
    const d = drafts({ a: { mode: "EXISTING", label: "chain" }, b: { mode: "NEW", name: " Kamar  bandh " }, c: { mode: "EXISTING", label: "CHAIN" } });
    expect(save(lines, d)).toEqual({
      patch: { itemTypes: { a: { action: "MAP", label: "chain" }, b: { action: "CREATE", label: "Kamar bandh" } } },
      changes: 2,
    });
  });

  it("a new type of this import picked from the list is sent as a new type under that name (no line points at another)", () => {
    const lines = [line("a"), line("b")];
    const d = drafts({ a: { mode: "NEW", name: "Jhumka" }, b: { mode: "EXISTING", label: "Jhumka" } });
    expect(save(lines, d)).toMatchObject({ patch: { itemTypes: { a: { action: "CREATE", label: "Jhumka" }, b: { action: "CREATE", label: "Jhumka" } } } });
  });

  it("an automatic match the owner changes is sent (Payel → Payal)", () => {
    const lines = [line("anklet", { decided: "AUTO", labels: ["Anklet"], needsType: false, text: "Payel" })];
    expect(save(lines, drafts({ anklet: { mode: "NEW", name: "Payal" } }))).toMatchObject({ patch: { itemTypes: { anklet: { action: "CREATE", label: "Payal" } } } });
  });

  it("a suggestion is stored only for a line that was on screen (A12)", () => {
    const lines = [line("tops", { suggestedType: "Earrings" }), line("tops2", { suggestedType: "Earrings" })];
    expect(save(lines, EMPTY_DRAFTS, ["tops"])).toEqual({ patch: { itemTypes: { tops: { action: "MAP", label: "Earrings" } } }, changes: 1 });
    expect(save(lines, EMPTY_DRAFTS, [])).toEqual({ patch: {}, changes: 0 });
  });

  it("a line with a name that is too long stops the Save and is named; nothing is sent", () => {
    const lines = [line("a"), line("b")];
    expect(save(lines, drafts({ a: { mode: "NEW", name: "x".repeat(51) }, b: { mode: "NEW", name: "Fine" } }))).toEqual({ problem: ITEM_TYPE_TEXTS.fixLines, keys: ["a"] });
  });

  it("an unfinished choice (no type picked, or a blank new name) is not sent and does not stop the Save (fix 7)", () => {
    const lines = [line("a"), line("b"), line("c")];
    const d = drafts({ a: { mode: "NEW", name: "  " }, b: { mode: "EXISTING", label: null }, c: { mode: "NEW", name: "Fine" } });
    expect(save(lines, d)).toEqual({ patch: { itemTypes: { c: { action: "CREATE", label: "Fine" } } }, changes: 1 });
    expect(isUnfinished({ mode: "NEW", name: "  " })).toBe(true);
    expect(isUnfinished({ mode: "EXISTING", label: null })).toBe(true);
    expect(isUnfinished({ mode: "EXISTING", label: "Chain" })).toBe(false);
  });

  it("metals for lines that need one, and purity pairs merged into the stored table", () => {
    const lines = [line("a", { needsMetal: true, needsType: false, decided: "AUTO", labels: ["Chain"] })];
    const purity = { [`Chain\u0000GOLD`]: "91.6" };
    const result = buildItemTypesPatch(lines, drafts({}, { metals: { a: "GOLD" }, purity }), LIST, new Set(), [{ itemType: "Chain", metal: "GOLD" }], {
      purity: { mode: "TABLE", rows: [{ itemType: "chain", metal: "GOLD", purity: "80" }, { itemType: "Ring", metal: "GOLD", purity: "91.6" }] },
    });
    expect(result).toEqual({
      patch: {
        metalByType: { a: "GOLD" },
        purity: { mode: "TABLE", rows: [{ itemType: "Ring", metal: "GOLD", purity: "91.6" }, { itemType: "Chain", metal: "GOLD", purity: "91.6" }] },
      },
      changes: 2,
    });
  });

  it("every patch a Save builds is a body the answers route accepts", () => {
    const lines = [line("a", { needsMetal: true }), line("b"), line("c", { suggestedType: "Earrings" })];
    const result = buildItemTypesPatch(
      lines,
      drafts({ a: { mode: "NEW", name: "कड़ा  Set" }, b: { mode: "EXISTING", label: "Nath Set" } }, { metals: { a: "SILVER" }, purity: { [`Chain\u0000SILVER`]: "80" } }),
      LIST,
      new Set(["c"]),
      [{ itemType: "Chain", metal: "SILVER" }],
      {},
    );
    if ("problem" in result) throw new Error(result.problem);
    expect(result.changes).toBe(5);
    expect(AnswersPatchSchema.safeParse(result.patch).success).toBe(true);
  });

  it("a purity that is not a number is refused before sending", () => {
    const result = buildItemTypesPatch([line("a")], drafts({}, { purity: { [`Ring\u0000GOLD`]: "22K" } }), LIST, new Set(), [{ itemType: "Ring", metal: "GOLD" }], {});
    expect(result).toEqual({ problem: ITEM_TYPE_TEXTS.purity, keys: [] });
  });

  it("unsaved changes count only the owner's own choices (for the leave warning)", () => {
    const lines = [line("a", { suggestedType: "Earrings" }), line("b", { decided: "MAP", labels: ["Chain"], needsType: false })];
    const pairs = [{ itemType: "Ring", metal: "GOLD" as const }, { itemType: "Ring", metal: "SILVER" as const }];
    expect(unsavedCount(lines, EMPTY_DRAFTS, LIST, pairs)).toBe(0);
    expect(unsavedCount(lines, drafts({ b: { mode: "EXISTING", label: "chain" } }), LIST, pairs)).toBe(0);
    expect(unsavedCount(lines, drafts({ a: { mode: "EXISTING", label: "Chain" } }, { purity: { "Ring\u0000GOLD": "91.6", "Ring\u0000SILVER": " " } }), LIST, pairs)).toBe(2);
  });

  it("only what Save would send counts (fix 7): unfinished, wrong and stray drafts count 0, so no leave warning", () => {
    const lines = [line("a"), line("b"), line("c", { needsMetal: true }), line("d")];
    const pairs = [{ itemType: "Ring", metal: "GOLD" as const }];
    const unfinished = drafts({ a: { mode: "EXISTING", label: null }, b: { mode: "NEW", name: "" } });
    expect(unsavedCount(lines, unfinished, LIST, pairs)).toBe(0);
    // A metal for a line that needs none, purity for a pair not asked or not a number, a name too long: not sent.
    const stray = drafts({ d: { mode: "NEW", name: "x".repeat(51) } }, { metals: { a: "GOLD" }, purity: { "Chain\u0000GOLD": "80", "Ring\u0000GOLD": "22K" } });
    expect(unsavedCount(lines, stray, LIST, pairs)).toBe(0);
    // Finished choices count exactly what the patch sends.
    const finished = drafts({ a: { mode: "EXISTING", label: "Chain" }, b: { mode: "NEW", name: "" } }, { metals: { c: "SILVER" }, purity: { "Ring\u0000GOLD": "91.6" } });
    const built = buildItemTypesPatch(lines, finished, LIST, new Set(), pairs, {});
    expect("changes" in built && built.changes).toBe(3);
    expect(unsavedCount(lines, finished, LIST, pairs)).toBe(3);
  });

  it("an unfinished line shows that it is not saved", () => {
    const open = line("a");
    expect(lineNotes(open, [open], drafts({ a: { mode: "EXISTING", label: null } }), LIST)).toContain("Choose a type to finish this line. Until then it is not saved.");
    expect(ITEM_TYPE_TEXTS.unfinishedChip).toBe("Not finished");
  });

  it("after a Save, only what was sent leaves the drafts; an unfinished choice stays", () => {
    const lines = [line("a"), line("b"), line("c", { needsMetal: true })];
    const pairs = [{ itemType: "Ring", metal: "GOLD" as const }];
    const before = drafts({ a: { mode: "EXISTING", label: "Chain" }, b: { mode: "EXISTING", label: null } }, { metals: { c: "GOLD" }, purity: { "Ring\u0000GOLD": "91.6" } });
    const built = buildItemTypesPatch(lines, before, LIST, new Set(), pairs, {});
    if (!("patch" in built)) throw new Error("no patch");
    expect(draftsAfterSave(before, built.patch)).toEqual(drafts({ b: { mode: "EXISTING", label: null } }));
    expect(isEmptyDrafts(draftsAfterSave(before, built.patch))).toBe(false);
    expect(isEmptyDrafts(EMPTY_DRAFTS)).toBe(true);
  });
});

describe("filters and search", () => {
  const lines = [
    line("tops", { text: "Tops jodi", suggestedType: "Earrings" }),
    line("chain", { text: "चांदी चैन १", decided: "AUTO", labels: ["Chain"], needsType: false }),
    line("kamarbandh", { decided: "CREATE", labels: ["Kamarbandh"], name: "Kamarbandh", needsType: false }),
    line("hasli", { decided: "MAP", labels: ["Chain"], needsType: false, needsMetal: true }),
  ];
  const keys = (filter: Parameters<typeof inFilter>[2], d = EMPTY_DRAFTS) => lines.filter((entry) => inFilter(entry, d, filter, LIST)).map((entry) => entry.key);

  it("needs a choice, new types, matched automatically, not saved", () => {
    expect(keys("OPEN")).toEqual(["tops", "hasli"]);
    expect(keys("NEW")).toEqual(["kamarbandh"]);
    expect(keys("AUTO")).toEqual(["chain"]);
    expect(keys("UNSAVED", drafts({ chain: { mode: "NEW", name: "Sone Chain" } }))).toEqual(["chain"]);
    expect(keys("ALL")).toHaveLength(4);
  });

  it("search ignores case and spacing, and finds the text, the type and the name being typed", () => {
    expect(lines.filter((entry) => matchesSearch(entry, EMPTY_DRAFTS, "  TOPS ")).map((entry) => entry.key)).toEqual(["tops"]);
    expect(lines.filter((entry) => matchesSearch(entry, EMPTY_DRAFTS, "chain")).map((entry) => entry.key)).toEqual(["chain", "hasli"]);
    expect(lines.filter((entry) => matchesSearch(entry, EMPTY_DRAFTS, "चैन")).map((entry) => entry.key)).toEqual(["chain"]);
    expect(lines.filter((entry) => matchesSearch(entry, drafts({ tops: { mode: "NEW", name: "Jhumki" } }), "jhum")).map((entry) => entry.key)).toEqual(["tops"]);
  });
});

describe("O3: the line's note when the metal picks the type", () => {
  const variants = { GOLD: "Gold Chain", SILVER: "Silver Chain" };
  const o3 = line("chain", { needsType: false, needsMetal: true, metalVariants: variants });

  it("says which type each metal gives, until the owner picks a type by hand", () => {
    const note = "The type follows the metal: Gold Chain for gold, Silver Chain for silver.";
    expect(ITEM_TYPE_TEXTS.metalDecides(variants)).toBe(note);
    expect(lineNotes(o3, [o3], EMPTY_DRAFTS, LIST)).toContain(note);
    const byHand: Drafts = { ...EMPTY_DRAFTS, types: { chain: { mode: "EXISTING", label: "Chain" } } };
    expect(lineNotes(o3, [o3], byHand, LIST)).not.toContain(note);
    expect(inFilter(o3, EMPTY_DRAFTS, "OPEN", LIST)).toBe(true);
  });

  it("Save sends the metal only", () => {
    const built = buildItemTypesPatch([o3], { ...EMPTY_DRAFTS, metals: { chain: "SILVER" } }, LIST, new Set(["chain"]), [], {});
    expect(built).toEqual({ patch: { metalByType: { chain: "SILVER" } }, changes: 1 });
  });
});

describe("O2: one type picked for a line with gold and silver rows", () => {
  const note = "This name has gold and silver rows. Your choice applies to both. You can change single rows in the preview.";
  const both = line("kamarbandh", { bothMetals: true });

  it("shows the note once the owner picks a type, saved or not", () => {
    expect(ITEM_TYPE_TEXTS.bothMetals).toBe(note);
    expect(lineNotes(both, [both], EMPTY_DRAFTS, LIST)).not.toContain(note);
    expect(lineNotes(both, [both], drafts({ kamarbandh: { mode: "EXISTING", label: "Chain" } }), LIST)).toContain(note);
    expect(lineNotes(both, [both], drafts({ kamarbandh: { mode: "NEW", name: "Kamarbandh" } }), LIST)).toContain(note);
    const saved = line("kamarbandh", { bothMetals: true, decided: "MAP", labels: ["Chain"], needsType: false });
    expect(lineNotes(saved, [saved], EMPTY_DRAFTS, LIST)).toContain(note);
  });

  it("not for an unfinished choice, an automatic match, or a line of one metal", () => {
    expect(lineNotes(both, [both], drafts({ kamarbandh: { mode: "EXISTING", label: null } }), LIST)).not.toContain(note);
    const auto = line("chain", { bothMetals: true, decided: "AUTO", labels: ["Chain"], needsType: false });
    expect(lineNotes(auto, [auto], EMPTY_DRAFTS, LIST)).not.toContain(note);
    const one = line("kamarbandh");
    expect(lineNotes(one, [one], drafts({ kamarbandh: { mode: "EXISTING", label: "Chain" } }), LIST)).not.toContain(note);
  });
});
