// GET    /api/import/[importId] — status, mapping, open questions, blockers,
//                                 counts and one page of staged rows.
// DELETE /api/import/[importId] — discard an uncommitted import.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { type ImportRouteContext, badRequest, conflict, importIdOf, notFound, respond } from "@/lib/import/review/http";
import { ReadQuerySchema, parse } from "@/lib/import/review/schemas";
import { readImport } from "@/lib/import/review/service";
import { discardImport } from "@/lib/import/review/store";

export async function GET(request: Request, context: ImportRouteContext) {
  return respond("read", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const query = parse(ReadQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (!query) throw badRequest();
    return NextResponse.json(await readImport(access.userId, importId, query));
  });
}

export async function DELETE(_request: Request, context: ImportRouteContext) {
  return respond("discard", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    const outcome = await discardImport(access.userId, importId);
    if (outcome === "not_found") throw notFound();
    if (outcome === "not_open") throw conflict("NOT_OPEN");
    return NextResponse.json({ status: "DISCARDED" });
  });
}
