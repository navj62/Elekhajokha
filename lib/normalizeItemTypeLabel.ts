/**
 * Stored label form for PledgeItemType rows: the owner's spelling, tidied.
 *
 * Trims the ends and collapses every run of whitespace to one space. Case is
 * kept exactly as typed — "22K Ring" stays "22K Ring", "SBI" stays "SBI".
 */
export function normalizeItemTypeLabel(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/**
 * Comparison key for duplicate checks: two labels are the same item type when
 * their keys are equal, i.e. they differ only in case or spacing. Never store
 * this value — it is for comparing only.
 */
export function itemTypeLabelKey(raw: string): string {
  return normalizeItemTypeLabel(raw).toLowerCase();
}
