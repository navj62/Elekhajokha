// lib/import/review/http.ts
//
// Shared response helpers for the import API routes. Error bodies carry a
// generic message and a stable code only: never an error message from a
// library, a stack trace, a cell value or a name. Logs carry the route and the
// error class name only.

import "server-only";
import { NextResponse } from "next/server";

/** Thrown anywhere under a route to answer with a status and a stable code. */
export class ImportHttpError extends Error {
  readonly status: number;
  readonly code: string;
  /** Safe extras for the body: numbers and codes only, never file contents. */
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message = "Request failed", extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "ImportHttpError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const notFound = () => new ImportHttpError(404, "NOT_FOUND", "Not Found");
export const badRequest = (code = "VALIDATION") => new ImportHttpError(400, code, "Invalid request");
export const conflict = (code: string) => new ImportHttpError(409, code, "The import changed or is not in the right state");
/** A type chosen on the Item types step or a row that is not in the shared list (deleted meanwhile, or never a type). */
export const unknownItemType = () =>
  new ImportHttpError(400, "UNKNOWN_ITEM_TYPE", "That item type is not in the list any more. Choose again.");

/** Runs a route body; turns ImportHttpError into its response and anything else into a generic 500. */
export async function respond(route: string, body: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await body();
  } catch (err) {
    if (err instanceof ImportHttpError) {
      return NextResponse.json({ error: err.message, code: err.code, ...err.extra }, { status: err.status });
    }
    // Prisma: interactive transaction timed out or could not start in time.
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "P2028") {
      return NextResponse.json({ error: "The import is taking too long. Try again.", code: "STAGE_TIMEOUT" }, { status: 503 });
    }
    console.error(`[import/${route}] failed:`, err instanceof Error ? err.name : "unknown");
    return NextResponse.json({ error: "Server Error", code: "SERVER_ERROR" }, { status: 500 });
  }
}

/** The request body as JSON, or a 400. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw badRequest("INVALID_JSON");
  }
}

export type ImportRouteContext = { params: Promise<{ importId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The import id from the URL. Anything that is not a uuid is "not found", like an id of another shop. */
export async function importIdOf(context: ImportRouteContext): Promise<string> {
  const { importId } = await context.params;
  if (!UUID.test(importId)) throw notFound();
  return importId;
}
