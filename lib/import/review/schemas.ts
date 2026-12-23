// lib/import/review/schemas.ts
//
// Zod schemas for every import API body and query. All strict: an unknown key
// is a 400, so nothing extra rides along into a stored JSON value.

import { z } from "zod";
import { FIELD_KEYS, LAYOUTS, type FieldKey } from "../ai/fields";
import type { ColumnMapping, FieldMapping } from "../ai/mappingSchema";
import { typeName } from "../stage/itemType";
import { MAX_ANSWER_KEY, PURITY_ANSWERS, ROW_ANSWER_GRAMS } from "../stage/types";

const MAX_KEYS = 2000;
/** A per-subject answer key. Item-type and metal answers are keyed by the item text's typeKey; a longer one has no line. */
const key = z.string().min(1).max(MAX_ANSWER_KEY);
const text = (max: number) => z.string().trim().min(1).max(max);
const decimal = z.string().trim().regex(/^\d{1,6}(\.\d{1,4})?$/);
const fieldKey = z.enum(FIELD_KEYS as [FieldKey, ...FieldKey[]]);
const metal = z.enum(["GOLD", "SILVER"]);

/** The app's item type rule (app/api/item-types/route.ts): at most 50 characters. Checked on the stored spelling. */
export const MAX_TYPE_NAME = 50;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * An item type name as the owner wrote it: stored in its one spelling
 * (typeName), 1 to 50 characters like the app's own rule, and no control
 * characters (the app has no character rule; a NUL would fail in Postgres).
 */
export const typeNameSchema = z
  .string()
  .max(500)
  .transform(typeName)
  .pipe(
    z
      .string()
      .min(1)
      .max(MAX_TYPE_NAME)
      .refine((name) => !CONTROL.test(name)),
  );

/**
 * A map of per-subject answers; null removes the answer for that subject. Read as its own entries and
 * rebuilt with Object.fromEntries, so a subject named like an Object.prototype property ("constructor",
 * "__proto__") is kept as an answer like any other (z.record drops "__proto__" without a word).
 */
function answers<T extends z.ZodType>(value: T): z.ZodType<Record<string, z.output<T> | null>, Record<string, z.input<T> | null>> {
  const isMap = (map: unknown): map is Record<string, unknown> => typeof map === "object" && map !== null && !Array.isArray(map);
  const schema = z
    // Anything but a plain object is refused: an array would otherwise read as entries.
    .preprocess((map) => (isMap(map) ? Object.entries(map) : null), z.array(z.tuple([key, value.nullable()])).max(MAX_KEYS))
    .transform((entries) => Object.fromEntries(entries) as Record<string, z.output<T> | null>);
  // preprocess takes `unknown`: state the map's input type, so the screens' bodies stay checked at compile time.
  return schema as unknown as z.ZodType<Record<string, z.output<T> | null>, Record<string, z.input<T> | null>>;
}

// ─── Mapping ─────────────────────────────────────────────────────────────────

/** The owner's confirmed mapping: a layout and, per field, a column or null. Fields left out are "not in this file". */
export const MappingConfirmSchema = z.strictObject({
  layout: z.enum(LAYOUTS),
  fields: z.partialRecord(fieldKey, z.string().min(1).max(500).nullable()),
});

export type MappingProblem = "UNKNOWN_COLUMN" | "NAME_REQUIRED";

/** Checks a confirmed mapping against the sheet's headers and turns it into the stored mapping. */
export function toConfirmedMapping(
  body: z.infer<typeof MappingConfirmSchema>,
  headers: readonly string[],
): { ok: true; mapping: ColumnMapping } | { ok: false; problem: MappingProblem } {
  const known = new Set(headers);
  const fields = {} as Record<FieldKey, FieldMapping>;
  for (const field of FIELD_KEYS) {
    const column = body.fields[field] ?? null;
    if (column !== null && !known.has(column)) return { ok: false, problem: "UNKNOWN_COLUMN" };
    fields[field] = { column, confidence: 1 };
  }
  if (fields["customer.name"].column === null) return { ok: false, problem: "NAME_REQUIRED" };
  return { ok: true, mapping: { layout: body.layout, fields, questions: [] } };
}

/** Same layout and the same column for every field. */
export function sameMapping(a: ColumnMapping, b: ColumnMapping): boolean {
  return a.layout === b.layout && FIELD_KEYS.every((field) => (a.fields[field]?.column ?? null) === (b.fields[field]?.column ?? null));
}

// ─── File-wide answers ───────────────────────────────────────────────────────

const dateOrder = z.enum(["DMY", "MDY"]);

/** A patch of FileAnswers: a key left out is untouched; null clears it; the per-subject maps merge by subject. */
export const AnswersPatchSchema = z.strictObject({
  layout: z.enum(["ROW_PER_PLEDGE", "ROW_PER_ITEM", "CUSTOMERS_ONLY"]).nullable().optional(),
  region: z
    .discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("ONE"), value: text(200) }),
      z.strictObject({ mode: z.literal("FROM_ADDRESS") }),
      z.strictObject({ mode: z.literal("FULL_ADDRESS") }),
    ])
    .nullable()
    .optional(),
  address: z
    .discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("USE_REGION") }),
      z.strictObject({ mode: z.literal("ONE"), value: text(500) }),
    ])
    .nullable()
    .optional(),
  rateUnit: z.enum(["MONTHLY", "YEARLY"]).nullable().optional(),
  interestRate: decimal.nullable().optional(),
  compounding: z
    .strictObject({ allowCompounding: z.boolean(), compoundingDuration: z.enum(["MONTHLY", "HALFYEARLY", "YEARLY"]) })
    .nullable()
    .optional(),
  dateOrder: z
    .strictObject({ pledgeDate: dateOrder.nullable().optional(), releaseDate: dateOrder.nullable().optional() })
    .nullable()
    .optional(),
  singleWeight: z.boolean().nullable().optional(),
  weightUnits: answers(z.enum(["g", "kg", "mg"])).nullable().optional(),
  tola: z
    .discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("CONVERT"), gramsPerTola: decimal }),
      z.strictObject({ mode: z.literal("MANUAL") }),
    ])
    .nullable()
    .optional(),
  invalidMobiles: z.boolean().nullable().optional(),
  purity: z
    .discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("DEFAULT"), gold: decimal, silver: decimal }),
      z.strictObject({
        mode: z.literal("TABLE"),
        rows: z.array(z.strictObject({ itemType: text(100), metal, purity: decimal })).max(MAX_KEYS),
      }),
    ])
    .nullable()
    .optional(),
  metalByType: answers(metal).nullable().optional(),
  itemTypes: answers(z.strictObject({ action: z.enum(["MAP", "CREATE"]), label: typeNameSchema })).nullable().optional(),
  duration: z.enum(["PERIODS", "DAYS", "MONTHS", "SKIP"]).nullable().optional(),
  groupItemRows: z.boolean().nullable().optional(),
  statusValues: answers(z.enum(["ACTIVE", "RELEASED", "SOLD"])).nullable().optional(),
  samePerson: answers(z.boolean()).nullable().optional(),
  existingCustomers: answers(
    z.discriminatedUnion("action", [
      z.strictObject({ action: z.literal("LINK"), customerId: z.string().min(1).max(100) }),
      z.strictObject({ action: z.literal("CREATE") }),
    ]),
  )
    .nullable()
    .optional(),
});

export type AnswersPatch = z.infer<typeof AnswersPatchSchema>;

/** Keys of FileAnswers that hold one answer per subject and merge by subject. */
const MAP_KEYS = ["weightUnits", "metalByType", "itemTypes", "statusValues", "samePerson", "existingCustomers", "dateOrder"] as const;

/** Applies a patch to stored answers. Returns a new object; nulls remove. */
export function mergeAnswers(current: Record<string, unknown>, patch: AnswersPatch): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const [name, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) {
      delete next[name];
      continue;
    }
    if ((MAP_KEYS as readonly string[]).includes(name)) {
      // A Map, never subject assignment: "__proto__" must stay an answer (lib/import/ownKey.ts).
      const merged = new Map(Object.entries((next[name] as Record<string, unknown> | undefined) ?? {}));
      for (const [subject, answer] of Object.entries(value as Record<string, unknown>)) {
        if (answer === null || answer === undefined) merged.delete(subject);
        else merged.set(subject, answer);
      }
      if (merged.size === 0) delete next[name];
      else next[name] = Object.fromEntries(merged);
      continue;
    }
    next[name] = value;
  }
  return next;
}

/**
 * File-wide answers about the values of a column. When the confirmed mapping
 * changes they are cleared and asked again (owner rule): the column they were
 * about may no longer be the one that is read.
 */
export const COLUMN_VALUE_ANSWERS = [
  "rateUnit",
  "dateOrder",
  "singleWeight",
  "duration",
  "weightUnits",
  "tola",
  "statusValues",
  "invalidMobiles",
] as const;

export function withoutColumnValueAnswers(answersNow: Record<string, unknown>): Record<string, unknown> {
  const next = { ...answersNow };
  for (const name of COLUMN_VALUE_ANSWERS) delete next[name];
  return next;
}

// ─── Row changes ─────────────────────────────────────────────────────────────

const rowRef = z.string().regex(/^(customer|pledge|item):\d{1,7}$/);

/**
 * `value: null` blanks the cell; `reset: true` removes the edit and goes back to the file's value.
 * The item type is never typed on a row (owner decision D6): its value is a type from the shared
 * list, chosen by name, and it cannot be blanked; `reset` goes back to the Item types step's choice.
 */
export const RowEditSchema = z
  .union([
    z.strictObject({ rowRef, field: fieldKey, value: z.string().max(500).nullable() }),
    z.strictObject({ rowRef, field: fieldKey, reset: z.literal(true) }),
  ])
  .superRefine((body, ctx) => {
    if (body.field !== "item.itemType" || !("value" in body)) return;
    if (body.value === null || !typeNameSchema.safeParse(body.value).success) ctx.addIssue({ code: "custom", message: "Not an item type" });
  });

export const RowExcludeSchema = z.union([
  z.strictObject({ action: z.literal("exclude"), rowRef }),
  z.strictObject({ action: z.literal("include"), rowNumbers: z.array(z.number().int().min(1).max(9_999_999)).min(1).max(5000) }),
]);

export const RowAnswerSchema = z.union([
  z.strictObject({ rowRef, field: z.literal("item.grossWeight"), choice: z.literal(ROW_ANSWER_GRAMS) }),
  z.strictObject({ rowRef, field: z.literal("item.purity"), choice: z.enum(PURITY_ANSWERS) }),
  z.strictObject({ rowRef, field: z.literal("customer.mobile"), choice: z.string().regex(/^[6-9]\d{9}$/) }),
]);

/** `pledgeRowRef: null` takes the item out of the pledge it was placed in. */
export const RowPlaceSchema = z.strictObject({
  rowRef: z.string().regex(/^item:\d{1,7}$/),
  pledgeRowRef: z.string().regex(/^pledge:\d{1,7}$/).nullable(),
});

// ─── Read ────────────────────────────────────────────────────────────────────

export const READ_KINDS = ["CUSTOMER", "PLEDGE", "UNPLACED_ITEM", "EXCLUDED"] as const;
export const MAX_PAGE_SIZE = 100;

export const ReadQuerySchema = z.strictObject({
  kind: z.enum(READ_KINDS).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
  filter: z.enum(["all", "problems"]).default("all"),
  /** "1": include the lines of the Item types step (left out otherwise: up to 2,000 of them). */
  itemTypes: z.literal("1").optional(),
});

/** GET /api/import: one page of this shop's imports. */
export const ListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

/** Parses with a schema or throws nothing: the caller turns `null` into a 400. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}
