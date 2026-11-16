// POST /api/import/[importId]/mapping — propose a mapping: the shop's cached
//      mapping for the same header row, else one AI call inside the daily
//      limit, else manual mapping. Never an error for the owner.
// PUT  /api/import/[importId]/mapping — the owner confirms or edits the
//      mapping; the import is staged.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { MappingConfirmSchema, parse } from "@/lib/import/review/schemas";
import { confirmMapping, proposeMapping } from "@/lib/import/review/service";

// The AI call has a 45 s deadline of its own (lib/import/ai/mapColumns.ts).
export const maxDuration = 60;

export async function POST(_request: Request, context: ImportRouteContext) {
  return respond("mapping.propose", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await proposeMapping(access.userId, importId));
  });
}

export async function PUT(request: Request, context: ImportRouteContext) {
  return respond("mapping.confirm", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const body = parse(MappingConfirmSchema, await readJson(request));
    if (!body) throw badRequest();
    return NextResponse.json(await confirmMapping(access.userId, importId, body));
  });
}
