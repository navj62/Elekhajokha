// The import pages exist only for a shop the import feature is enabled for:
// master switch IMPORT_FEATURE_ENABLED and the shop's Clerk id on
// IMPORT_ENABLED_SHOP_IDS, decided on the server. Any other shop gets the
// app's 404, the same as a page that does not exist. Every import API route
// also checks this, plus the subscription and the tenant scope, on its own.

import { notFound } from "next/navigation";
import AppShell from "@/components/layout/AppShell";
import { isImportEnabledForSignedInShop } from "@/lib/import/pageAccess";

export const dynamic = "force-dynamic";

export default async function ImportLayout({ children }: { children: React.ReactNode }) {
  if (!(await isImportEnabledForSignedInShop())) notFound();
  return <AppShell>{children}</AppShell>;
}
