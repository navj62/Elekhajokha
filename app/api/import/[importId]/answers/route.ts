// PATCH /api/import/[importId]/answers — file-wide answers and the lines of
// the two review tables (Item setup, Possible duplicate people). A partial
// patch: a key left out is untouched, null clears it. The import is re-staged.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { type ImportRouteContext, badRequest, importIdOf, readJson, respond } from "@/lib/import/review/http";
import { AnswersPatchSchema, parse } from "@/lib/import/review/schemas";
import { patchAnswers } from "@/lib/import/review/service";

export async function PATCH(request: Request, context: ImportRouteContext) {
  return respond("answers", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const patch = parse(AnswersPatchSchema, await readJson(request));
    if (!patch) throw badRequest();
    return NextResponse.json(await patchAnswers(access.userId, importId, patch));
  });
}
