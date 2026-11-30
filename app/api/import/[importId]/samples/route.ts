// GET /api/import/[importId]/samples — up to 3 distinct non-empty values per
// column from the first 50 data rows, for the mapping screen. The owner's own
// file, this shop only, while the import is UPLOADED, MAPPED or IN_REVIEW.

import { NextResponse } from "next/server";
import { requireImportAccess } from "@/lib/import/guard";
import { type ImportRouteContext, importIdOf, respond } from "@/lib/import/review/http";
import { readSamples } from "@/lib/import/review/service";

export async function GET(_request: Request, context: ImportRouteContext) {
  return respond("samples", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const importId = await importIdOf(context);
    return NextResponse.json(await readSamples(access.userId, importId), { headers: { "cache-control": "no-store" } });
  });
}
