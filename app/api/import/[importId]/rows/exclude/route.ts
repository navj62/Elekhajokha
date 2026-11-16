// POST /api/import/[importId]/rows/exclude — exclude a staged customer,
// pledge or item, or include excluded sheet rows again. The import is re-staged.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { excludeOps } from "@/lib/import/review/changes";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { RowExcludeSchema, parse } from "@/lib/import/review/schemas";
import { changeRows } from "@/lib/import/review/service";

export async function POST(request: Request, context: ImportRouteContext) {
  return respond("rows.exclude", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const body = parse(RowExcludeSchema, await readJson(request));
    if (!body) throw badRequest();
    return NextResponse.json(await changeRows(access.userId, importId, (_state, current) => excludeOps(current, body)));
  });
}
