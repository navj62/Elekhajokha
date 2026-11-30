// lib/import/stage/options.ts
//
// Every option label the staging engine offers the owner, in one file with no
// imports, so the import screens (client code) can match an answer to the very
// strings the server sends. The stage files import these lists from here and
// re-export their old names; changing a label here changes it everywhere.

export const LAYOUT_OPTIONS = [
  "One row per pledge",
  "One row per item (several rows can be one pledge)",
  "Customers only (no pledges)",
];

export const REGION_OPTIONS = [
  "One region for all customers",
  "Take it from each address",
  "Use the full address as the region",
];
export const ADDRESS_OPTIONS = ["Use the customer's region as the address", "One address for all customers"];
export const SAME_PERSON_OPTIONS = ["Same person", "Different people"];
export const EXISTING_OPTIONS = ["Link to the existing customer", "Create a new customer"];
export const INVALID_MOBILE_OPTIONS = ["Yes, import them without a mobile", "No, I will fix the numbers"];

export const DATE_ORDER_OPTIONS = ["Day first (31/12/2025)", "Month first (12/31/2025)"];
export const RATE_UNIT_OPTIONS = ["Per month", "Per year"];
export const COMPOUNDING_OPTIONS = ["No compounding (simple interest)", "Monthly", "Half-yearly", "Yearly"];
export const STATUS_OPTIONS = ["Active", "Released", "Sold"];
export const GROUP_ITEMS_OPTIONS = ["Yes, group them", "No, each row is its own pledge"];

/** The first DURATION option, offered only when the column header holds a number of days. */
export const durationPeriodsOption = (periodDays: number): string => `Periods of ${periodDays} days`;
export const isDurationPeriodsOption = (label: string): boolean => /^Periods of \d+ days$/.test(label);
export const DURATION_OPTIONS = ["Days", "Months", "Do not import this column"];

export const TOLA_OPTIONS = ["11.664 g (standard tola)", "10 g", "I will enter these weights in grams"];
export const SINGLE_WEIGHT_OPTIONS = ["Yes, use it as both", "No, I will enter the net weight"];
export const PURITY_OPTIONS = ["One purity for gold and one for silver", "Purity for each item type and metal"];
export const WEIGHT_UNIT_OPTIONS = ["Grams", "Kilograms", "Milligrams"];

/** Row question on a gold item heavier than PLAUSIBLE_GOLD_ITEM_MAX_GRAMS. */
export const HEAVY_GOLD_OPTIONS = ["Yes, it is in grams", "No, I will correct it"];
/** Row question on a purity cell that could be karat, fineness or percent. */
export const PURITY_QUESTION_OPTIONS = ["Karat (e.g. 22)", "Fineness (e.g. 916)", "Percent (e.g. 91.6)"];
