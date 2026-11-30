// The screens' answer builders: every option the staging engine can offer
// turns into a body the answers route accepts, nothing is pre-selected except
// the documented type hint, and the bulk action only fills what the owner has
// not decided.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIELD_KEYS } from "../../../lib/import/ai/fields";
import type { ColumnMapping, FieldMapping } from "../../../lib/import/ai/mappingSchema";
import { extractTable, findHeaderRow, readSheet } from "../../../lib/import/parse";
import { AnswersPatchSchema, RowAnswerSchema } from "../../../lib/import/review/schemas";
import { type FileQuestion, stageImport } from "../../../lib/import/stage";
import * as O from "../../../lib/import/stage/options";
import type { DuplicatePersonRow, ItemSetupRow } from "../../../lib/import/stage/types";
import {
  buildFileAnswer,
  buildItemSetupPatch,
  buildPeoplePatch,
  bulkFill,
  bulkTargets,
  canCreateType,
  initialItemSetupDrafts,
  purityKey,
  rowQuestionAction,
  typedValueProblem,
  valueNeededFor,
} from "../../../lib/import/ui/answerOptions";
import { CATALOGUE, NOW } from "../stage/helpers";

const SAMPLES = path.resolve(__dirname, "../../../samples");

async function openQuestionsOf(fileName: string): Promise<FileQuestion[]> {
  const sheet = await readSheet(readFileSync(path.join(SAMPLES, fileName)), fileName);
  const header = findHeaderRow(sheet.rows);
  if (header === null) throw new Error("no header");
  const key = JSON.parse(readFileSync(path.join(SAMPLES, "expected", fileName.replace(/\.\w+$/, ".json")), "utf8")) as {
    layout: ColumnMapping["layout"];
    fields: Record<string, string | null>;
  };
  const fields = {} as Record<(typeof FIELD_KEYS)[number], FieldMapping>;
  for (const k of FIELD_KEYS) fields[k] = { column: key.fields[k] ?? null, confidence: 1 };
  const result = stageImport({
    table: extractTable(sheet.rows, header),
    merges: sheet.merges,
    mapping: { layout: key.layout, fields, questions: [] },
    answers: {},
    context: { itemTypes: CATALOGUE, existingCustomers: [] },
    now: NOW,
  });
  return result.openQuestions;
}

const VALUES = { text: "Nepanagar", gold: "91.6", silver: "80" };
const RATE = { text: "24" };

const question = (kind: FileQuestion["kind"], options: string[], subject?: string): FileQuestion => ({
  id: subject ? `${kind}:${subject}` : kind,
  kind,
  field: "x",
  message: "m",
  options,
  ...(subject ? { subject } : {}),
  rowCount: 1,
  decisions: 1,
});

/** Every plain question kind with the options the stage offers (incl. conditional ones). */
const SYNTHETIC: FileQuestion[] = [
  question("LAYOUT", O.LAYOUT_OPTIONS),
  question("REGION", O.REGION_OPTIONS),
  question("ADDRESS", O.ADDRESS_OPTIONS),
  question("INVALID_MOBILES", O.INVALID_MOBILE_OPTIONS),
  question("DATE_ORDER", O.DATE_ORDER_OPTIONS, "pledgeDate"),
  question("DATE_ORDER", O.DATE_ORDER_OPTIONS, "releaseDate"),
  question("RATE_UNIT", O.RATE_UNIT_OPTIONS),
  question("COMPOUNDING", O.COMPOUNDING_OPTIONS),
  question("STATUS_VALUE", O.STATUS_OPTIONS, "chalu"),
  question("DURATION", [O.durationPeriodsOption(15), ...O.DURATION_OPTIONS]),
  question("DURATION", O.DURATION_OPTIONS),
  question("GROUP_ITEMS", O.GROUP_ITEMS_OPTIONS),
  question("TOLA", O.TOLA_OPTIONS),
  question("WEIGHT_UNIT", O.WEIGHT_UNIT_OPTIONS, "gm"),
  question("SINGLE_WEIGHT", O.SINGLE_WEIGHT_OPTIONS),
  question("PURITY", O.PURITY_OPTIONS),
];

function expectAccepted(q: FileQuestion, option: string | null) {
  const values = q.kind === "MISSING_RATE" ? RATE : VALUES;
  const patch = buildFileAnswer(q, option, values);
  expect(patch, `${q.id} / ${option}`).not.toBeNull();
  expect(AnswersPatchSchema.safeParse(patch).success, `${q.id} / ${option}`).toBe(true);
  return patch;
}

describe("buildFileAnswer", () => {
  it("every option of every plain question kind gives a body the answers route accepts", () => {
    for (const q of SYNTHETIC) for (const option of q.options ?? []) expectAccepted(q, option);
    expectAccepted(question("MISSING_RATE", []), null);
  });

  it.each(["1_php_ledger_export.csv", "2_jeweller_contacts_masked.xlsx", "3_jeweller_contacts_dirty.csv", "4_messy_ledger_hindi.xlsx"])(
    "every option the stage really offers for %s maps to an accepted body",
    async (file) => {
      const questions = await openQuestionsOf(file);
      expect(questions.length).toBeGreaterThan(0);
      for (const q of questions) {
        if (q.kind === "ITEM_SETUP" || q.kind === "DUPLICATE_PEOPLE") continue;
        if (q.kind === "MISSING_RATE") expectAccepted(q, null);
        for (const option of q.options ?? []) expectAccepted(q, option);
      }
    },
  );

  it("maps the meaning, not the position", () => {
    expect(buildFileAnswer(question("DURATION", O.DURATION_OPTIONS), "Days")).toEqual({ duration: "DAYS" });
    expect(buildFileAnswer(question("DURATION", [O.durationPeriodsOption(15), ...O.DURATION_OPTIONS]), "Days")).toEqual({ duration: "DAYS" });
    expect(buildFileAnswer(question("DURATION", [O.durationPeriodsOption(15), ...O.DURATION_OPTIONS]), "Periods of 15 days")).toEqual({ duration: "PERIODS" });
    expect(buildFileAnswer(question("COMPOUNDING", O.COMPOUNDING_OPTIONS), "No compounding (simple interest)")).toEqual({
      compounding: { allowCompounding: false, compoundingDuration: "MONTHLY" },
    });
    expect(buildFileAnswer(question("RATE_UNIT", O.RATE_UNIT_OPTIONS), "Per year")).toEqual({ rateUnit: "YEARLY" });
    expect(buildFileAnswer(question("STATUS_VALUE", O.STATUS_OPTIONS, "chalu"), "Released")).toEqual({ statusValues: { chalu: "RELEASED" } });
    expect(buildFileAnswer(question("TOLA", O.TOLA_OPTIONS), "10 g")).toEqual({ tola: { mode: "CONVERT", gramsPerTola: "10" } });
    expect(buildFileAnswer(question("PURITY", O.PURITY_OPTIONS), O.PURITY_OPTIONS[1] ?? "")).toEqual({ purity: { mode: "TABLE", rows: [] } });
  });

  it("an option the question does not offer, or no option, gives nothing", () => {
    expect(buildFileAnswer(question("RATE_UNIT", O.RATE_UNIT_OPTIONS), "Per week")).toBeNull();
    expect(buildFileAnswer(question("RATE_UNIT", O.RATE_UNIT_OPTIONS), null)).toBeNull();
    expect(buildFileAnswer(question("REGION", [O.REGION_OPTIONS[0] ?? ""]), O.REGION_OPTIONS[1] ?? "")).toBeNull();
  });

  it("typed values are required and checked as text, never parsed", () => {
    const region = question("REGION", O.REGION_OPTIONS);
    expect(valueNeededFor(region, O.REGION_OPTIONS[0] ?? "")).toMatchObject({ kind: "text", max: 200 });
    expect(buildFileAnswer(region, O.REGION_OPTIONS[0] ?? "", { text: "  " })).toBeNull();
    expect(buildFileAnswer(region, O.REGION_OPTIONS[0] ?? "", { text: " Khargone " })).toEqual({ region: { mode: "ONE", value: "Khargone" } });

    const rate = question("MISSING_RATE", []);
    for (const bad of ["", "abc", "1,5", "-2", "1e3", "24.12345"]) expect(buildFileAnswer(rate, null, { text: bad })).toBeNull();
    expect(buildFileAnswer(rate, null, { text: "18.5" })).toEqual({ interestRate: "18.5" });

    const purity = question("PURITY", O.PURITY_OPTIONS);
    expect(typedValueProblem(valueNeededFor(purity, O.PURITY_OPTIONS[0] ?? ""), { gold: "91.6" })).not.toBeNull();
    expect(buildFileAnswer(purity, O.PURITY_OPTIONS[0] ?? "", { gold: "91.6", silver: "80" })).toEqual({
      purity: { mode: "DEFAULT", gold: "91.6", silver: "80" },
    });
  });
});

describe("Item setup table", () => {
  const rows: ItemSetupRow[] = [
    { key: "tops", text: "Tops", rowCount: 3, needsType: true, suggestedType: "Earrings", needsMetal: true },
    { key: "kada", text: "Kada", rowCount: 2, needsType: true, needsMetal: true },
    { key: "ring", text: "Ring", rowCount: 1, needsType: false, needsMetal: true },
  ];

  it("pre-selects only the documented type hint; never a metal, never a type without a hint", () => {
    expect(initialItemSetupDrafts(rows)).toEqual({ tops: { type: { action: "MAP", label: "Earrings" } } });
  });

  it("sends only the lines the owner filled, and the body is accepted", () => {
    const built = buildItemSetupPatch(rows, { kada: { type: { action: "CREATE", label: "Kada" }, metal: "SILVER" } }, [], {}, {});
    if ("problem" in built) throw new Error(built.problem);
    expect(built.patch).toEqual({ itemTypes: { kada: { action: "CREATE", label: "Kada" } }, metalByType: { kada: "SILVER" } });
    expect(built.filled).toBe(2);
    expect(AnswersPatchSchema.safeParse(built.patch).success).toBe(true);
  });

  it("purity rows merge into the stored per-type table, the same pair replaced", () => {
    const built = buildItemSetupPatch(
      rows,
      {},
      [{ itemType: "Ring", metal: "GOLD" }],
      { [purityKey("Ring", "GOLD")]: "91.6" },
      { purity: { mode: "TABLE", rows: [{ itemType: "Chain", metal: "SILVER", purity: "80" }, { itemType: "Ring", metal: "GOLD", purity: "75" }] } },
    );
    if ("problem" in built) throw new Error(built.problem);
    expect(built.patch.purity).toEqual({
      mode: "TABLE",
      rows: [
        { itemType: "Chain", metal: "SILVER", purity: "80" },
        { itemType: "Ring", metal: "GOLD", purity: "91.6" },
      ],
    });
    expect(AnswersPatchSchema.safeParse(built.patch).success).toBe(true);
  });

  it("a purity that is not a number, or a type name over 50 characters, is refused before sending", () => {
    expect(buildItemSetupPatch(rows, {}, [{ itemType: "Ring", metal: "GOLD" }], { [purityKey("Ring", "GOLD")]: "22K" }, {})).toHaveProperty("problem");
    const long = "x".repeat(51);
    expect(canCreateType(long)).toBe(false);
    expect(buildItemSetupPatch(rows, { kada: { type: { action: "CREATE", label: long } } }, [], {}, {})).toHaveProperty("problem");
  });
});

describe("Possible duplicate people table", () => {
  const rows: DuplicatePersonRow[] = [
    { subject: "address:2", name: "Ramesh", differs: "address", values: ["A", "B"], rowCount: 2 },
    { subject: "region:5", name: "Suresh", differs: "region", values: ["X", "Y"], rowCount: 2 },
    { subject: "customer:9", name: "Lata", differs: "existing", values: ["Indore"], existing: [{ customerId: "c1", region: "Indore" }], rowCount: 1 },
  ];

  it("sends only decided lines; a link must name one of the line's customers", () => {
    const { patch, filled } = buildPeoplePatch(rows, { "address:2": { same: false }, "customer:9": { link: "c1" } });
    expect(patch).toEqual({ samePerson: { "address:2": false }, existingCustomers: { "customer:9": { action: "LINK", customerId: "c1" } } });
    expect(filled).toBe(2);
    expect(AnswersPatchSchema.safeParse(patch).success).toBe(true);
    expect(buildPeoplePatch(rows, { "customer:9": { link: "someone-else" } }).filled).toBe(0);
  });

  it("bulk fill sets only undecided same/different lines, never link lines, and counts them", () => {
    const decided = { "address:2": { same: false } } as const;
    expect(bulkTargets(rows, decided).map((row) => row.subject)).toEqual(["region:5"]);
    const { drafts, count } = bulkFill(rows, decided, true);
    expect(count).toBe(1);
    expect(drafts).toEqual({ "address:2": { same: false }, "region:5": { same: true } });
    expect(drafts["customer:9"]).toBeUndefined();
  });
});

describe("row questions", () => {
  const issue = (field: string, options: string[]) => ({ rowRef: "x", field, kind: "question" as const, message: "m", options });

  it("heavy gold: yes is an answer, no opens the weight for editing", () => {
    const q = issue("grossWeight", O.HEAVY_GOLD_OPTIONS);
    const yes = rowQuestionAction("item:7", q, O.HEAVY_GOLD_OPTIONS[0] ?? "");
    expect(yes).toEqual({ send: { rowRef: "item:7", field: "item.grossWeight", choice: "GRAMS" } });
    expect(rowQuestionAction("item:7", q, O.HEAVY_GOLD_OPTIONS[1] ?? "")).toEqual({ editField: "item.grossWeight" });
  });

  it("purity cell and two mobiles give bodies the row-answer route accepts", () => {
    for (const option of O.PURITY_QUESTION_OPTIONS) {
      const action = rowQuestionAction("item:7", issue("purity", O.PURITY_QUESTION_OPTIONS), option);
      if (!action || !("send" in action)) throw new Error("no answer");
      expect(RowAnswerSchema.safeParse(action.send).success).toBe(true);
    }
    const mobile = rowQuestionAction("customer:3", issue("mobile", ["9876543210", "9123456780"]), "9123456780");
    expect(mobile).toEqual({ send: { rowRef: "customer:3", field: "customer.mobile", choice: "9123456780" } });
  });

  it("an option the issue does not offer, or a non-question issue, gives nothing", () => {
    expect(rowQuestionAction("item:7", issue("purity", O.PURITY_QUESTION_OPTIONS), "Grams")).toBeNull();
    expect(rowQuestionAction("item:7", { ...issue("purity", O.PURITY_QUESTION_OPTIONS), kind: "error" }, "Karat (e.g. 22)")).toBeNull();
  });
});
