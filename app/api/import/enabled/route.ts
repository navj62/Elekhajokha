// GET /api/import/enabled
//
// Tells the app shell whether to show the Import nav entry for the signed-in
// shop. 200 { enabled: true } only when the master switch is on and the shop's
// Clerk id is on IMPORT_ENABLED_SHOP_IDS; otherwise 404, the same answer the
// other import routes give when the feature is off for a shop.

import { NextResponse } from "next/server";
import { isImportEnabledForSignedInShop } from "@/lib/import/pageAccess";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    if (await isImportEnabledForSignedInShop()) {
      return NextResponse.json({ enabled: true }, { headers: { "cache-control": "no-store" } });
    }
  } catch (err) {
    console.error("[import/enabled] failed:", err instanceof Error ? err.name : "unknown");
  }
  return NextResponse.json({ error: "Not Found", code: "NOT_FOUND" }, { status: 404 });
}
