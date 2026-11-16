// GET  /api/import — this shop's imports, newest first, paged (no staged data).
// POST /api/import — upload a ledger file (docs/import-feature.md §4 step 1-2).
//
// The file is parsed inside this request and never stored: only the parsed
// sheet is kept. A workbook with several sheets and no chosen sheet returns
// the sheet list and stores nothing; the browser sends the same file again
// with `sheetName`.

import { NextResponse } from "next/server";
import { headerSignature } from "@/lib/import/ai/headerSignature";
import { requireImportAccess } from "@/lib/import/guard";
import { IMPORT_LIMITS, ImportParseError, extractTable, findHeaderRow, listSheets, readSheet } from "@/lib/import/parse";
import { ImportHttpError, badRequest, respond } from "@/lib/import/review/http";
import { ListQuerySchema, parse } from "@/lib/import/review/schemas";
import { listShopImports } from "@/lib/import/review/service";
import { createImport } from "@/lib/import/review/store";

/** Room for the multipart framing and the other form fields around a file of the maximum size. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

const tooLarge = () => new ImportHttpError(413, "FILE_TOO_LARGE", "The file is larger than 4 MB.");

/** The file's own name, without any path, at most 255 characters. */
function baseName(name: string): string {
  return (name.split(/[\\/]/).pop() ?? "").slice(-255);
}

export async function GET(request: Request) {
  return respond("list", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;
    const query = parse(ListQuerySchema, Object.fromEntries(new URL(request.url).searchParams));
    if (!query) throw badRequest();
    return NextResponse.json(await listShopImports(access.userId, query));
  });
}

export async function POST(request: Request) {
  return respond("upload", async () => {
    const access = await requireImportAccess();
    if (!access.ok) return access.response;

    // Refused on the declared size before a byte of the body is read.
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > IMPORT_LIMITS.maxBytes + FORM_OVERHEAD_BYTES) throw tooLarge();

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw badRequest("INVALID_FORM");
    }
    const file = form.get("file");
    if (!(file instanceof File)) throw badRequest("NO_FILE");
    // And on the actual bytes: the header can be missing or wrong.
    if (file.size > IMPORT_LIMITS.maxBytes) throw tooLarge();
    const wanted = form.get("sheetName");
    if (wanted !== null && (typeof wanted !== "string" || wanted.length > 255)) throw badRequest("VALIDATION");

    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length > IMPORT_LIMITS.maxBytes) throw tooLarge();
    const fileName = baseName(file.name);

    try {
      // Type from the content, not only the extension; zip-bomb and size caps inside.
      const { sheets } = await listSheets(buffer, fileName);
      if (sheets.length > 1 && (wanted === null || wanted === "")) {
        return NextResponse.json({ needsSheet: true, sheets: sheets.map((sheet) => sheet.name) });
      }
      const sheet = await readSheet(buffer, fileName, wanted === null || wanted === "" ? undefined : wanted);
      const headerIndex = findHeaderRow(sheet.rows);
      if (headerIndex === null) throw new ImportParseError("NO_HEADER_ROW");
      const table = extractTable(sheet.rows, headerIndex);
      if (table.rows.length === 0) throw new ImportHttpError(422, "NO_DATA_ROWS", "No data rows were found under the header row.");

      const created = await createImport(
        access.userId,
        { fileName, fileSize: buffer.length, sheetName: sheet.sheetName, headerSignature: headerSignature(table.headers) },
        table,
        sheet.merges,
      );
      return NextResponse.json(
        {
          importId: created.id,
          sheetName: sheet.sheetName,
          headers: table.headers,
          headerRowNumber: table.headerRowNumber,
          rowCount: table.rows.length,
          skipped: table.skipped,
        },
        { status: 201 },
      );
    } catch (err) {
      // The parser's messages are fixed texts: they never contain file contents.
      if (err instanceof ImportParseError) {
        throw new ImportHttpError(err.code === "FILE_TOO_LARGE" ? 413 : 422, err.code, err.message);
      }
      throw err;
    }
  });
}
