// POST /api/import/[importId]/undo — remove everything the import created,
// if nothing has been done to it since. Refused with the reasons otherwise.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { undo } from "@/lib/import/commit/service";
import { type ImportRouteContext, importIdOf, respond } from "@/lib/import/review/http";

// Vercel's limit for this function. Each request is one short transaction (lib/import/commit/store.ts).
export const maxDuration = 60;

export async function POST(_request: Request, context: ImportRouteContext) {
  return respond("undo", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await undo(access.userId, importId));
  });
}
