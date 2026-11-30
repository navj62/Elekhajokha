// lib/import/pageAccess.ts
//
// Whether the import feature is on for the signed-in shop, for the import page
// layout and for GET /api/import/enabled (the nav entry). Master switch +
// Clerk session + IMPORT_ENABLED_SHOP_IDS; no database read.
//
// This is a visibility check only. Every import API route still runs the full
// requireImportAccess() (DB user, suspension, subscription, tenant scoping).

import "server-only";
import { auth } from "@clerk/nextjs/server";
import { isImportEnabledForShop, isImportFeatureEnabled } from "@/lib/import/featureFlag";

export async function isImportEnabledForSignedInShop(): Promise<boolean> {
  // Flag off: decided before touching the session, like the API guard.
  if (!isImportFeatureEnabled()) return false;
  const { userId } = await auth();
  return isImportEnabledForShop(userId);
}
