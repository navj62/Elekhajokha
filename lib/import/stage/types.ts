// lib/import/stage/types.ts
//
// Types for the staging step (docs/import-feature.md §4 step 5, §7, §8):
// a parsed table plus a confirmed mapping becomes staged customers, pledges
// and items with issues and questions. Pure and client-safe: no server imports.

import type { FieldKey } from "../ai/fields";
import type { ColumnMapping } from "../ai/mappingSchema";
import type { DateOrder } from "../normalize/dates";
import type { RateUnit } from "../normalize/interestRate";
import type { CellValue, MergedRange, Table } from "../parse";
import type { ImportIssue } from "../types";

export type Metal = "GOLD" | "SILVER";
export type Compounding = "MONTHLY" | "HALFYEARLY" | "YEARLY";
export type StagedStatus = "ACTIVE" | "RELEASED" | "SOLD";
export type StageLayout = "ROW_PER_PLEDGE" | "ROW_PER_ITEM" | "CUSTOMERS_ONLY";

/** One row of the shop's PledgeItemType catalogue (isDefault OR owned by the shop). */
export type CatalogueItemType = { id: string; label: string; isDefault: boolean };

/** One of the shop's existing, not deleted customers. `nameKey` is normalizeNameKey(name). */
export type ExistingCustomer = { id: string; nameKey: string; region: string };

export type StageContext = {
  itemTypes: readonly CatalogueItemType[];
  existingCustomers: readonly ExistingCustomer[];
};

export type ItemTypeAnswer =
  /** Use an existing catalogue type. */
  | { action: "MAP"; label: string }
  /** Create a new custom type for the shop at commit. */
  | { action: "CREATE"; label: string };

export type PurityAnswer =
  /** One purity (percent) for all gold items and one for all silver items. */
  | { mode: "DEFAULT"; gold: string; silver: string }
  /** Purity (percent) per item type AND metal. */
  | { mode: "TABLE"; rows: readonly { itemType: string; metal: Metal; purity: string }[] };

export type ExistingCustomerAnswer = { action: "LINK"; customerId: string } | { action: "CREATE" };

/**
 * Answers given so far. Every key is optional: a missing answer leaves its
 * question open. Keys of the per-type maps are the `subject` of the question.
 */
export type FileAnswers = {
  layout?: StageLayout;
  region?: { mode: "ONE"; value: string } | { mode: "FROM_ADDRESS" } | { mode: "FULL_ADDRESS" };
  address?: { mode: "USE_REGION" } | { mode: "ONE"; value: string };
  rateUnit?: RateUnit;
  /** Percent per year, when the file has no rate column. */
  interestRate?: string;
  compounding?: { allowCompounding: boolean; compoundingDuration: Compounding };
  dateOrder?: { pledgeDate?: DateOrder; releaseDate?: DateOrder };
  /** One weight column: use it as both gross and net weight? */
  singleWeight?: boolean;
  weightUnits?: Record<string, "g" | "kg" | "mg">;
  /** Weights written in tola: convert with this many grams per tola, or leave them for the owner to enter. */
  tola?: { mode: "CONVERT"; gramsPerTola: string } | { mode: "MANUAL" };
  /** Mobile numbers that are not valid: true imports those customers without a mobile. */
  invalidMobiles?: boolean;
  purity?: PurityAnswer;
  metalByType?: Record<string, Metal>;
  itemTypes?: Record<string, ItemTypeAnswer>;
  duration?: "PERIODS" | "DAYS" | "MONTHS" | "SKIP";
  /** ROW_PER_ITEM without a pledge number: group by same customer + date + amount? */
  groupItemRows?: boolean;
  statusValues?: Record<string, StagedStatus>;
  /** "Possible duplicate people" answers, keyed by the line's `subject`. */
  samePerson?: Record<string, boolean>;
  /**
   * Link-or-create answers for names that match an existing customer, keyed by
   * the customer's anchor (existingCustomerSubject: "customer:<first sheet row>").
   */
  existingCustomers?: Record<string, ExistingCustomerAnswer>;
};

export type FileQuestionKind =
  | "LAYOUT"
  | "REGION"
  | "ADDRESS"
  | "RATE_UNIT"
  | "MISSING_RATE"
  | "COMPOUNDING"
  | "DATE_ORDER"
  | "SINGLE_WEIGHT"
  | "WEIGHT_UNIT"
  | "TOLA"
  | "PURITY"
  | "ITEM_SETUP"
  | "DUPLICATE_PEOPLE"
  | "INVALID_MOBILES"
  | "DURATION"
  | "GROUP_ITEMS"
  | "STATUS_VALUE";

/**
 * One line of the Item types step: one distinct item text of the file (by
 * typeKey: spelling variants, metal words, numbers and pair words fold into
 * one line), whether or not it still needs a decision.
 */
export type ItemTypeLine = {
  /** typeKey of the text; the key of FileAnswers.itemTypes and FileAnswers.metalByType. */
  key: string;
  /** The text as first written in the file (first sheet row of the line). */
  text: string;
  /** The text cleaned (metal words, numbers and bracket codes removed): the name a new type starts from. */
  cleaned: string;
  /** Other spellings of the text that fold into this line. */
  otherSpellings: number;
  /** Item rows of the line (rows excluded from the import are not counted). */
  rowCount: number;
  /** The first sheet rows of the line, at most 3. */
  exampleRows: number[];
  /**
   * How the line's type is set: by the owner (existing type `MAP` or new type
   * `CREATE`), matched automatically (`AUTO`), or not yet (null).
   */
  decided: "MAP" | "CREATE" | "AUTO" | null;
  /** The type the line's rows get; AUTO: every type matched (one per metal when the shop has e.g. Gold Chain and Silver Chain). */
  labels: string[];
  /** CREATE: the name as the owner wrote it (stored spelling). */
  name?: string;
  /** CREATE whose name is a type the shop already has: that type, in the shop's spelling. */
  joins?: { label: string; source: "STANDARD" | "YOURS" };
  /** CREATE of a new type: how many other lines create the same type. */
  sharedWith?: number;
  /** The shop's list writes the line's type more than once; `labels` holds the one used. */
  duplicateInCatalogue?: boolean;
  /** Rows of the line still waiting for a type (not counting rows with their own type). */
  needsType: boolean;
  needsMetal: boolean;
  /** A catalogue type to pre-select, only while the line needs a type; the owner confirms it. */
  suggestedType?: string;
  /** Catalogue types that fit the text equally (owner decision A7): the owner chooses. */
  tie?: string[];
  /**
   * Owner decision O3: the only types that fit are the gold and the silver one of one name ("Gold Chain",
   * "Silver Chain") and the metal is not known: only the metal is asked (one decision), the type follows
   * it. The owner can still choose a type by hand.
   */
  metalVariants?: { GOLD: string; SILVER: string };
  /** Owner decision O2: the line has gold rows and silver rows (not counting rows with their own type). */
  bothMetals?: true;
  /** Rows of the line whose type was chosen on the row itself (owner decision A1: they keep it). */
  ownChoices: number;
};

/** One entry of the shared item type list every dropdown reads (D3): the shop's types plus this import's new ones. */
export type ItemTypeEntry = { label: string; source: "STANDARD" | "YOURS" | "NEW" };

/**
 * One line of the "Possible duplicate people" table. Two kinds of line:
 * the name appears in the file with different details (same person or
 * different people), or the name matches a customer the shop already has
 * (link to that customer or create a new one).
 */
export type DuplicatePersonRow = {
  /**
   * Key of the answer, anchored on the first sheet row of the group:
   * FileAnswers.samePerson for "region" / "address" / "mobile" lines;
   * FileAnswers.existingCustomers ("customer:<row>") for "existing" lines.
   */
  subject: string;
  name: string;
  differs: "region" | "address" | "mobile" | "existing";
  /** The differing values; for "existing", the regions of the matching customers. */
  values: string[];
  /** "existing" only: the customers that can be linked to. */
  existing?: { customerId: string; region: string }[];
  rowCount: number;
};

/**
 * One step for the owner: a question asked once for the whole file or a
 * column, or a review table with one decision per line.
 */
export type FileQuestion = {
  /** Stable id: the kind, plus ":" + subject for per-value questions. */
  id: string;
  kind: FileQuestionKind;
  /** Target field the answer feeds, e.g. "item.metalType". */
  field: string;
  message: string;
  options?: string[];
  /** What the question is about: a status word, a unit word, a date column. */
  subject?: string;
  /** PURITY only: the item type and metal pairs found in the file. */
  combos?: { itemType: string; metal: Metal }[];
  /** ITEM_SETUP only, purity mode "per type": the type and metal pairs with no purity yet. (Its lines: StageResult.itemTypeLines.) */
  purityRows?: { itemType: string; metal: Metal }[];
  /** DUPLICATE_PEOPLE only. */
  peopleRows?: DuplicatePersonRow[];
  /** How many data rows the answer affects. */
  rowCount: number;
  /** Individual decisions inside this step: 1 for a plain question, one per cell to fill for a table. */
  decisions: number;
};

/** Something the owner should know that needs no answer and blocks nothing. */
export type Notice = { kind: string; message: string; rowNumbers: number[] };

export type StagedCustomer = {
  /** "customer:<first sheet row>". */
  rowRef: string;
  customerRef: string;
  rowNumbers: number[];
  /** Normalized values, shaped for CustomerImportSchema. */
  data: Record<string, unknown>;
  raw: Record<string, CellValue>;
  /** Set when the owner chose to link to an existing customer. */
  link: { customerId: string } | null;
  issues: ImportIssue[];
  /** Linked customers only: the file's customer details are not written, so their issues are dropped. */
  notice?: string;
};

export type StagedItem = {
  /** "item:<sheet row>". */
  rowRef: string;
  rowNumber: number;
  /** Normalized values, shaped for PledgeItemImportSchema. */
  data: Record<string, unknown>;
  raw: Record<string, CellValue>;
  issues: ImportIssue[];
  /** The owner chose this item's type on the row itself (it keeps it when its line changes). */
  ownType?: true;
};

/**
 * An item row whose pledge number belongs to two customers while the row names
 * none. It is in no pledge and is never registered under the number, so no
 * later row can join it. The owner places it (or fixes or excludes the row).
 */
export type StagedUnplacedItem = {
  /** "item:<sheet row>". */
  rowRef: string;
  rowNumber: number;
  /** The pledge number as written in the file. */
  pledgeRef: string;
  /** Normalized values, shaped for PledgeItemImportSchema. */
  data: Record<string, unknown>;
  raw: Record<string, CellValue>;
  issues: ImportIssue[];
  /** The pledges that carry this pledge number: the owner places the item into one of them. */
  candidates: { rowRef: string; customerRef: string }[];
  /** The owner chose this item's type on the row itself. */
  ownType?: true;
};

export type StagedPledge = {
  /** "pledge:<first sheet row>". */
  rowRef: string;
  pledgeRef: string;
  customerRef: string;
  rowNumbers: number[];
  /** Normalized values, shaped for PledgeImportSchema (without `items`). */
  data: Record<string, unknown>;
  raw: Record<string, CellValue>;
  items: StagedItem[];
  issues: ImportIssue[];
};

export type StageCounts = {
  rows: number;
  customers: number;
  customersLinked: number;
  /** Real pledges only: unplaced items are not pledges. */
  pledges: number;
  /** Items inside pledges; unplaced items are counted in `unplacedItems`. */
  items: number;
  /** Item rows whose pledge number belongs to two customers. */
  unplacedItems: number;
  errors: number;
  /** Open file-wide steps (plain questions and review tables). */
  fileQuestions: number;
  /** Item texts in the Item setup table that still need a type. */
  itemTypeDecisions: number;
  /** Questions that sit on a single row. */
  rowQuestions: number;
  /** Rows marked "Needs your check" (kind "check"): blocking, but answered through a step, not counted as one. */
  needsCheck: number;
  /** Steps for the owner: file-wide steps plus row questions. */
  steps: number;
  /** Individual decisions: every line of every table, every plain question, every row question. */
  decisions: number;
  notices: number;
};

export type StageResult = {
  layout: StageLayout | "UNSURE";
  customers: StagedCustomer[];
  pledges: StagedPledge[];
  /** Items that belong to no pledge yet: each carries "Pledge number X belongs to two customers...". */
  unplacedItems: StagedUnplacedItem[];
  /** Custom item types the owner approved that at least one item uses; created at commit. */
  newItemTypes: string[];
  /** Every distinct item text of the file: the lines of the Item types step, in sheet order. */
  itemTypeLines: ItemTypeLine[];
  /** The one list every item type dropdown reads (D3): the shop's types, then this import's new ones. */
  itemTypeList: ItemTypeEntry[];
  openQuestions: FileQuestion[];
  notices: Notice[];
  counts: StageCounts;
  /** Individual decisions still open (same as counts.decisions). */
  totalQuestions: number;
};

/** "ROW": the sheet row stages nothing. "ITEM": the row's item is dropped; the row still carries its pledge. */
export type RowExclusion = "ROW" | "ITEM";

/** Answers to questions that sit on one row. */
/**
 * The longest key a per-subject answer may have (the answers API refuses longer ones). An item text whose
 * typeKey is longer gets no line on the Item types step: its rows are fixed on the row ("Choose the item
 * type"), so the screen never sends a key the server refuses.
 */
export const MAX_ANSWER_KEY = 1000;

export const ROW_ANSWER_GRAMS = "GRAMS";
export const PURITY_ANSWERS = ["karat", "fineness", "percent"] as const;

/**
 * The owner's decisions about single sheet rows, applied on every run so a
 * later answer never wipes them. All keyed by sheet row number.
 */
export type RowChanges = {
  /**
   * Edited values: sheet row -> field -> the value as the owner typed it (null = blank).
   * An edit is read like a file value, in the app's own units: grams, percent
   * per year, months.
   */
  overrides?: ReadonlyMap<number, Partial<Record<FieldKey, CellValue>>>;
  /**
   * Row questions: "item.grossWeight" -> ROW_ANSWER_GRAMS (the heavy gold item
   * is in grams); "item.purity" -> one of PURITY_ANSWERS.
   */
  rowAnswers?: ReadonlyMap<number, Partial<Record<FieldKey, string>>>;
  exclusions?: ReadonlyMap<number, RowExclusion>;
  /** Unplaced item's sheet row -> the first sheet row of the pledge it goes into. */
  placements?: ReadonlyMap<number, number>;
};

export type StageInput = {
  table: Table;
  merges: readonly MergedRange[];
  mapping: ColumnMapping;
  answers: FileAnswers;
  context: StageContext;
  rowChanges?: RowChanges;
  /** Only for the two-digit-year pivot; tests pass a fixed value. */
  now?: Date;
};
