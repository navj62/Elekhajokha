// PATCH /api/import/[importId]/rows — edit one value of a staged customer,
// pledge or item (or reset it to the file's value). Stored as an override per
// sheet row and field, re-applied on every re-stage.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { editOps } from "@/lib/import/review/changes";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { RowEditSchema, parse } from "@/lib/import/review/schemas";
import { changeRows } from "@/lib/import/review/service";

export async function PATCH(request: Request, context: ImportRouteContext) {
  return respond("rows.edit", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const body = parse(RowEditSchema, await readJson(request));
    if (!body) throw badRequest();
    return NextResponse.json(await changeRows(access.userId, importId, (state, current) => editOps(state, current, body)));
  });
}
