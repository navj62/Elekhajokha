// lib/import/featureFlag.ts
//
// Server-side switches for the whole import feature (docs/import-feature.md §13).
//
// 1. IMPORT_FEATURE_ENABLED — the master switch. Off by default: only the exact
//    value "true" turns it on.
// 2. IMPORT_ENABLED_SHOP_IDS — which shops get the feature while it is on
//    (owner decision, Phase 5): a comma-separated list of Clerk user ids
//    (user_…), so enabling a shop never needs a read of the production
//    database. Exactly "*" = every shop. Empty or missing = no shop. Blanks and
//    surrounding spaces are ignored. Anything that is not a valid Clerk id is
//    ignored and never treated as "*".
//
// Neither name has a NEXT_PUBLIC_ prefix, so neither is bundled into client code.

import "server-only";

export function isImportFeatureEnabled(): boolean {
  return process.env.IMPORT_FEATURE_ENABLED === "true";
}

/** A Clerk user id: "user_" and its base62 suffix. */
const CLERK_USER_ID = /^user_[A-Za-z0-9]{10,64}$/;

export type ShopAllowlist = { all: boolean; ids: ReadonlySet<string> };

/** Parses IMPORT_ENABLED_SHOP_IDS. Never throws; anything unusable enables nobody. */
export function parseShopAllowlist(raw: string | undefined): ShopAllowlist {
  const ids = new Set<string>();
  let all = false;
  for (const part of (raw ?? "").split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    if (entry === "*") {
      all = true;
      continue;
    }
    if (CLERK_USER_ID.test(entry)) ids.add(entry);
  }
  return { all, ids };
}

/**
 * The feature is on for this signed-in shop: master switch on AND the shop is
 * on the allowlist (or the list is "*"). No database read.
 */
export function isImportEnabledForShop(clerkUserId: string | null | undefined): boolean {
  if (!isImportFeatureEnabled()) return false;
  if (!clerkUserId) return false;
  const list = parseShopAllowlist(process.env.IMPORT_ENABLED_SHOP_IDS);
  return list.all || list.ids.has(clerkUserId);
}
