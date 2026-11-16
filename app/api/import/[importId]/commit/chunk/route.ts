// POST /api/import/[importId]/commit/chunk — write the next chunk of the
// import into the real tables. Safe to repeat: rows already written are
// skipped. Answers { done: true } with the counts when nothing is left.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { runChunk } from "@/lib/import/commit/service";
import { type ImportRouteContext, importIdOf, respond } from "@/lib/import/review/http";

// Vercel's limit for this function. Each request is one short transaction (lib/import/commit/store.ts).
export const maxDuration = 60;

export async function POST(_request: Request, context: ImportRouteContext) {
  return respond("commit.chunk", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await runChunk(access.userId, importId));
  });
}
