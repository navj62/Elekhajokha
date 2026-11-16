// POST /api/import/[importId]/commit — start the commit: re-stage with the
// shop's current data, refuse while anything blocks, then IN_REVIEW → COMMITTING.
// The browser then calls .../commit/chunk until it answers done.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { beginCommit } from "@/lib/import/commit/service";
import { type ImportRouteContext, importIdOf, respond } from "@/lib/import/review/http";

// Vercel's limit for this function. Each request is one short transaction (lib/import/commit/store.ts).
export const maxDuration = 60;

export async function POST(_request: Request, context: ImportRouteContext) {
  return respond("commit.start", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await beginCommit(access.userId, importId));
  });
}
