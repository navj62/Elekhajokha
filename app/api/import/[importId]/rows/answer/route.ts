// POST /api/import/[importId]/rows/answer — answer a question that sits on
// one row: heavy gold item, ambiguous purity cell, two mobiles in one cell.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { answerOps } from "@/lib/import/review/changes";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { RowAnswerSchema, parse } from "@/lib/import/review/schemas";
import { changeRows } from "@/lib/import/review/service";

export async function POST(request: Request, context: ImportRouteContext) {
  return respond("rows.answer", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const body = parse(RowAnswerSchema, await readJson(request));
    if (!body) throw badRequest();
    return NextResponse.json(await changeRows(access.userId, importId, (state, current) => answerOps(state, current, body)));
  });
}
