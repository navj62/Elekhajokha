// Shared set-up for the import route tests: calls the real route handlers
// with Request objects. Clerk and Prisma are mocked by each test file (the
// vi.mock calls must sit in the test file itself).

import { FIELD_KEYS, type FieldKey } from "../../../lib/import/ai/fields";
import type { ColumnMapping, FieldMapping } from "../../../lib/import/ai/mappingSchema";
import * as answers from "../../../app/api/import/[importId]/answers/route";
import * as commitChunk from "../../../app/api/import/[importId]/commit/chunk/route";
import * as commitResume from "../../../app/api/import/[importId]/commit/resume/route";
import * as commitStart from "../../../app/api/import/[importId]/commit/route";
import * as mapping from "../../../app/api/import/[importId]/mapping/route";
import * as one from "../../../app/api/import/[importId]/route";
import * as rowAnswer from "../../../app/api/import/[importId]/rows/answer/route";
import * as rowExclude from "../../../app/api/import/[importId]/rows/exclude/route";
import * as rowPlace from "../../../app/api/import/[importId]/rows/place/route";
import * as rows from "../../../app/api/import/[importId]/rows/route";
import * as samples from "../../../app/api/import/[importId]/samples/route";
import * as undo from "../../../app/api/import/[importId]/undo/route";
import * as upload from "../../../app/api/import/route";

export type Reply = { status: number; body: Record<string, unknown> };

async function reply(response: Response): Promise<Reply> {
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const ctx = (importId: string) => ({ params: Promise.resolve({ importId }) });
const json = (method: string, body: unknown) =>
  new Request("http://test/api/import", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const HEADERS = ["No", "Name", "Town", "Address", "Date", "Amount", "Rate", "Compounding", "Item", "Metal", "Gross", "Net", "Purity"];

export const COLUMNS: Partial<Record<FieldKey, string>> = {
  "pledge.pledgeRef": "No",
  "customer.name": "Name",
  "customer.region": "Town",
  "customer.address": "Address",
  "pledge.pledgeDate": "Date",
  "pledge.loanAmount": "Amount",
  "pledge.interestRate": "Rate",
  "pledge.compoundingDuration": "Compounding",
  "item.itemType": "Item",
  "item.metalType": "Metal",
  "item.grossWeight": "Gross",
  "item.netWeight": "Net",
  "item.purity": "Purity",
};

/** One complete ledger row; `over` replaces cells by header. Made-up people only. */
export function line(over: Record<string, string> = {}): string[] {
  const base: Record<string, string> = {
    No: "A-101",
    Name: "Ramesh Barde",
    Town: "Khargone",
    Address: "Bus Stand",
    Date: "2026-04-03",
    Amount: "5000",
    Rate: "24",
    Compounding: "Yearly",
    Item: "Ring",
    Metal: "Gold",
    Gross: "4",
    Net: "3.5",
    Purity: "22K",
  };
  return HEADERS.map((header) => over[header] ?? base[header] ?? "");
}

export function csv(lines: string[][], headers: string[] = HEADERS): string {
  const cell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return [headers, ...lines].map((cells) => cells.map(cell).join(",")).join("\n");
}

export function fullMapping(layout: ColumnMapping["layout"], columns: Partial<Record<FieldKey, string | null>> = COLUMNS): ColumnMapping {
  const fields = {} as Record<FieldKey, FieldMapping>;
  for (const key of FIELD_KEYS) fields[key] = { column: columns[key] ?? null, confidence: 1 };
  return { layout, fields, questions: [] };
}

export const api = {
  upload: async (content: string | Uint8Array, name = "ledger.csv", extra: { sheetName?: string; contentLength?: number } = {}) => {
    const form = new FormData();
    form.set("file", new File([content as BlobPart], name));
    if (extra.sheetName !== undefined) form.set("sheetName", extra.sheetName);
    const request = new Request("http://test/api/import", { method: "POST", body: form });
    if (extra.contentLength !== undefined) request.headers.set("content-length", String(extra.contentLength));
    return reply(await upload.POST(request));
  },
  list: async (query = "") => reply(await upload.GET(new Request(`http://test/api/import${query}`))),
  read: async (id: string, query = "") => reply(await one.GET(new Request(`http://test/api/import/${id}${query}`), ctx(id))),
  samples: async (id: string) => reply(await samples.GET(new Request(`http://test/api/import/${id}/samples`), ctx(id))),
  discard: async (id: string) => reply(await one.DELETE(new Request("http://test/x", { method: "DELETE" }), ctx(id))),
  propose: async (id: string) => reply(await mapping.POST(new Request("http://test/x", { method: "POST" }), ctx(id))),
  confirm: async (id: string, layout: string, fields: Partial<Record<FieldKey, string | null>> = COLUMNS) =>
    reply(await mapping.PUT(json("PUT", { layout, fields }), ctx(id))),
  answers: async (id: string, patch: unknown) => reply(await answers.PATCH(json("PATCH", patch), ctx(id))),
  edit: async (id: string, body: unknown) => reply(await rows.PATCH(json("PATCH", body), ctx(id))),
  exclude: async (id: string, body: unknown) => reply(await rowExclude.POST(json("POST", body), ctx(id))),
  rowAnswer: async (id: string, body: unknown) => reply(await rowAnswer.POST(json("POST", body), ctx(id))),
  place: async (id: string, body: unknown) => reply(await rowPlace.POST(json("POST", body), ctx(id))),
  commit: async (id: string) => reply(await commitStart.POST(new Request("http://test/x", { method: "POST" }), ctx(id))),
  chunk: async (id: string) => reply(await commitChunk.POST(new Request("http://test/x", { method: "POST" }), ctx(id))),
  resume: async (id: string) => reply(await commitResume.POST(new Request("http://test/x", { method: "POST" }), ctx(id))),
  undo: async (id: string) => reply(await undo.POST(new Request("http://test/x", { method: "POST" }), ctx(id))),
};

/** Every route that takes an import id, with a body that is valid for it. */
export const ROUTES_WITH_ID: [string, (id: string) => Promise<Reply>][] = [
  ["GET read", (id) => api.read(id, "?kind=CUSTOMER")],
  ["GET read excluded rows", (id) => api.read(id, "?kind=EXCLUDED")],
  ["GET read item types", (id) => api.read(id, "?itemTypes=1")],
  ["GET samples", (id) => api.samples(id)],
  ["POST mapping (propose)", (id) => api.propose(id)],
  ["PUT mapping (confirm)", (id) => api.confirm(id, "ROW_PER_PLEDGE")],
  ["PATCH answers", (id) => api.answers(id, { invalidMobiles: true })],
  ["PATCH rows (edit)", (id) => api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Someone Else" })],
  ["POST rows/exclude", (id) => api.exclude(id, { action: "exclude", rowRef: "pledge:2" })],
  ["POST rows/exclude (include)", (id) => api.exclude(id, { action: "include", rowNumbers: [2] })],
  ["POST rows/answer", (id) => api.rowAnswer(id, { rowRef: "item:2", field: "item.grossWeight", choice: "GRAMS" })],
  ["POST rows/place", (id) => api.place(id, { rowRef: "item:5", pledgeRowRef: "pledge:2" })],
  ["POST commit (start)", (id) => api.commit(id)],
  ["POST commit/chunk", (id) => api.chunk(id)],
  ["POST commit/resume", (id) => api.resume(id)],
  ["POST undo", (id) => api.undo(id)],
  ["DELETE discard", (id) => api.discard(id)],
];

/** The routes that change a staged import: all refused once a commit has started. */
export const STAGING_MUTATIONS: [string, (id: string) => Promise<Reply>][] = [
  ["PUT mapping (confirm)", (id) => api.confirm(id, "ROW_PER_PLEDGE")],
  ["PATCH answers", (id) => api.answers(id, { invalidMobiles: true })],
  ["PATCH rows (edit)", (id) => api.edit(id, { rowRef: "customer:2", field: "customer.name", value: "Someone Else" })],
  ["POST rows/exclude", (id) => api.exclude(id, { action: "exclude", rowRef: "pledge:2" })],
  ["POST rows/exclude (include)", (id) => api.exclude(id, { action: "include", rowNumbers: [2] })],
  ["POST rows/answer", (id) => api.rowAnswer(id, { rowRef: "item:2", field: "item.grossWeight", choice: "GRAMS" })],
  ["POST rows/place", (id) => api.place(id, { rowRef: "item:5", pledgeRowRef: "pledge:2" })],
  ["DELETE discard", (id) => api.discard(id)],
];

/** Uploads a CSV and confirms the full mapping: the import is IN_REVIEW. */
export async function staged(lines: string[][], layout = "ROW_PER_PLEDGE", fields = COLUMNS): Promise<string> {
  const uploaded = await api.upload(csv(lines));
  if (uploaded.status !== 201) throw new Error(`upload failed: ${uploaded.status} ${String(uploaded.body.code)}`);
  const id = String(uploaded.body.importId);
  const confirmed = await api.confirm(id, layout, fields);
  if (confirmed.status !== 200) throw new Error(`confirm failed: ${confirmed.status} ${String(confirmed.body.code)}`);
  return id;
}
