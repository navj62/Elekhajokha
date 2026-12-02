// lib/import/ui/api.ts
//
// Typed calls to /api/import/** for the import screens. Never throws: a network
// failure, a non-JSON body or an error status all come back as an ApiFailure
// with a stable code. The server's `error` text is kept only when it is a real
// message for the owner, not one of the generic bodies (see GENERIC_SERVER_TEXTS);
// messages.ts decides what the owner reads.

import type {
  ChunkReply,
  CommitStartReply,
  ImportList,
  ImportRead,
  ItemTypesReply,
  MappingConfirmBody,
  MappingProposal,
  ReadKind,
  ResumeReply,
  Samples,
  StageResponse,
  UndoReply,
  UploadReply,
} from "./types";
import type { AnswersPatchBody, RowAnswerBody, RowEditBody, RowExcludeBody, RowPlaceBody } from "./bodies";

export type ApiFailure = {
  ok: false;
  /** HTTP status; 0 for a network failure. */
  status: number;
  /** The server's code, or NETWORK / HTTP_<status> when it sent none. */
  code: string;
  /** The server's own message for the owner, when it sent one that is not generic. */
  message: string | null;
  body: Record<string, unknown>;
};

export type ApiResult<T> = { ok: true; status: number; data: T } | ApiFailure;

/** Error texts the import routes and the guard send for many codes at once: they say nothing to the owner. */
export const GENERIC_SERVER_TEXTS: ReadonlySet<string> = new Set([
  "Request failed",
  "Invalid request",
  "The import changed or is not in the right state",
  "Not Found",
  "Server Error",
  "Unauthorized",
  "Forbidden",
  "Subscription required",
  "User not found",
]);

/** Turns a response (or a thrown fetch) into an ApiResult. Exported for tests. */
export async function toResult<T>(response: Promise<Response>): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await response;
  } catch {
    return { ok: false, status: 0, code: "NETWORK", message: null, body: {} };
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    // Not JSON (a proxy page, an empty body): handled by status below.
  }
  if (res.ok) return { ok: true, status: res.status, data: body as T };
  const code = typeof body.code === "string" && body.code !== "" ? body.code : `HTTP_${res.status}`;
  const text = typeof body.error === "string" ? body.error.trim() : "";
  const message = text !== "" && !GENERIC_SERVER_TEXTS.has(text) ? text : null;
  return { ok: false, status: res.status, code, message, body };
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  cache: "no-store",
  headers: body === undefined ? undefined : { "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const base = (id: string) => `/api/import/${encodeURIComponent(id)}`;

/** `itemTypes`: include the lines of the Item types step (left out otherwise). */
export type ReadQuery = { kind?: ReadKind; filter?: "all" | "problems"; page?: number; pageSize?: number; itemTypes?: boolean };

export function readQueryString(query: ReadQuery = {}): string {
  const params = new URLSearchParams();
  if (query.kind) params.set("kind", query.kind);
  if (query.filter && query.filter !== "all") params.set("filter", query.filter);
  if (query.page && query.page > 1) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  if (query.itemTypes) params.set("itemTypes", "1");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

export const importApi = {
  list: (page = 1, pageSize = 20) =>
    toResult<ImportList>(fetch(`/api/import?page=${page}&pageSize=${pageSize}`, { cache: "no-store" })),

  upload: (file: File, sheetName?: string) => {
    const form = new FormData();
    form.set("file", file);
    if (sheetName !== undefined) form.set("sheetName", sheetName);
    return toResult<UploadReply>(fetch("/api/import", { method: "POST", body: form, cache: "no-store" }));
  },

  read: (id: string, query?: ReadQuery) => toResult<ImportRead>(fetch(`${base(id)}${readQueryString(query)}`, { cache: "no-store" })),
  discard: (id: string) => toResult<{ status: "DISCARDED" }>(fetch(base(id), json("DELETE"))),
  samples: (id: string) => toResult<Samples>(fetch(`${base(id)}/samples`, { cache: "no-store" })),

  proposeMapping: (id: string) => toResult<MappingProposal>(fetch(`${base(id)}/mapping`, json("POST"))),
  confirmMapping: (id: string, body: MappingConfirmBody) => toResult<StageResponse>(fetch(`${base(id)}/mapping`, json("PUT", body))),

  answers: (id: string, patch: AnswersPatchBody) => toResult<StageResponse>(fetch(`${base(id)}/answers`, json("PATCH", patch))),
  editRow: (id: string, body: RowEditBody) => toResult<StageResponse>(fetch(`${base(id)}/rows`, json("PATCH", body))),
  excludeRow: (id: string, body: RowExcludeBody) => toResult<StageResponse>(fetch(`${base(id)}/rows/exclude`, json("POST", body))),
  answerRow: (id: string, body: RowAnswerBody) => toResult<StageResponse>(fetch(`${base(id)}/rows/answer`, json("POST", body))),
  placeRow: (id: string, body: RowPlaceBody) => toResult<StageResponse>(fetch(`${base(id)}/rows/place`, json("POST", body))),

  startCommit: (id: string) => toResult<CommitStartReply>(fetch(`${base(id)}/commit`, json("POST"))),
  chunk: (id: string) => toResult<ChunkReply>(fetch(`${base(id)}/commit/chunk`, json("POST"))),
  resume: (id: string) => toResult<ResumeReply>(fetch(`${base(id)}/commit/resume`, json("POST"))),
  undo: (id: string) => toResult<UndoReply>(fetch(`${base(id)}/undo`, json("POST"))),

  itemTypes: () => toResult<ItemTypesReply>(fetch("/api/item-types", { cache: "no-store" })),
};

export type ImportApi = typeof importApi;
