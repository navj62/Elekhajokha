// POST /api/import/[importId]/commit/resume — a commit that stopped (FAILED)
// goes back to COMMITTING; the chunks continue from the first unwritten row.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { resume } from "@/lib/import/commit/service";
import { type ImportRouteContext, importIdOf, respond } from "@/lib/import/review/http";

// Vercel's limit for this function. Each request is one short transaction (lib/import/commit/store.ts).
export const maxDuration = 60;

export async function POST(_request: Request, context: ImportRouteContext) {
  return respond("commit.resume", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await resume(access.userId, importId));
  });
}
