/**
 * Canonical label form for PledgeItemType rows.
 *
 * "gold  ring", "GOLD RING", and "Gold Ring" all produce "Gold Ring".
 * Order of operations matters: lowercase first so the \b capitalise pass
 * operates on a uniform string, with no interaction between the two steps.
 */
export function normalizeItemTypeLabel(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
