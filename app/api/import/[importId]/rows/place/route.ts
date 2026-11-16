// POST /api/import/[importId]/rows/place — put an unplaced item into one of
// the pledges that carry its pledge number, or take it out again.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { placeOps } from "@/lib/import/review/changes";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { RowPlaceSchema, parse } from "@/lib/import/review/schemas";
import { changeRows } from "@/lib/import/review/service";

export async function POST(request: Request, context: ImportRouteContext) {
  return respond("rows.place", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const body = parse(RowPlaceSchema, await readJson(request));
    if (!body) throw badRequest();
    return NextResponse.json(await changeRows(access.userId, importId, (_state, current) => placeOps(current, body)));
  });
}
