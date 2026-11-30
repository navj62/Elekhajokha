// POST /api/import: the 4 MB cap (declared and actual), content sniffing,
// sheet choice without storing anything, and the daily upload limit.

import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./fakeDb")).fakePrisma }));

import { IMPORT_LIMITS } from "../../../lib/import/parse";
import { DAILY_UPLOAD_LIMIT } from "../../../lib/import/review/limits";
import { addShop, db, resetDb } from "./fakeDb";
import { HEADERS, api, csv, line } from "./harness";

async function workbook(sheets: Record<string, string[][]>): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) wb.addWorksheet(name).addRows(rows);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

beforeEach(() => {
  resetDb();
  addShop("clerk_a", "user_a");
  session.clerkUserId = "clerk_a";
  vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
  vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("upload", () => {
  it("the cap is 4 MB", () => {
    expect(IMPORT_LIMITS.maxBytes).toBe(4 * 1024 * 1024);
  });

  it("stores the parsed sheet, never the file, and answers with headers and counts only", async () => {
    const reply = await api.upload(csv([line(), line({ No: "A-102", Name: "Lata Kushwaha" })]));
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ sheetName: "CSV", headers: HEADERS, headerRowNumber: 1, rowCount: 2 });
    expect(JSON.stringify(reply.body)).not.toContain("Lata");

    expect(db.imports).toHaveLength(1);
    expect(db.imports[0]).toMatchObject({ userId: "user_a", status: "UPLOADED", fileName: "ledger.csv", rowCount: 2 });
    expect(db.imports[0]?.headerSignature).toMatch(/^[0-9a-f]{64}$/);
    // Only the parsed table is kept: no column anywhere holds the file's bytes.
    expect(Object.keys(db.importSources[0] ?? {}).sort()).toEqual(["createdAt", "importId", "merges", "table"]);
  });

  it("a declared size over the cap is refused before the body is read", async () => {
    const reply = await api.upload("Name,Town\nA,B\n", "ledger.csv", { contentLength: IMPORT_LIMITS.maxBytes + 200_000 });
    expect(reply).toMatchObject({ status: 413, body: { code: "FILE_TOO_LARGE" } });
    expect(db.imports).toEqual([]);
  });

  it("actual bytes over the cap are refused even when the declared size is small", async () => {
    const big = "Name,Town\n" + "a".repeat(IMPORT_LIMITS.maxBytes);
    const reply = await api.upload(big, "ledger.csv", { contentLength: 100 });
    expect(reply).toMatchObject({ status: 413, body: { code: "FILE_TOO_LARGE" } });
    expect(db.imports).toEqual([]);
  });

  it("content is sniffed: a renamed file is refused, and so is another type", async () => {
    expect(await api.upload(csv([line()]), "ledger.xlsx")).toMatchObject({ status: 422, body: { code: "TYPE_MISMATCH" } });
    expect(await api.upload("%PDF-1.7", "ledger.pdf")).toMatchObject({ status: 422, body: { code: "UNSUPPORTED_TYPE" } });
    expect(db.imports).toEqual([]);
  });

  it("a sheet with no data rows is refused and nothing is stored", async () => {
    const empty = await api.upload(csv([]));
    expect(empty.status).toBe(422);
    expect(db.imports).toEqual([]);
  });

  it("several sheets: the sheet list comes back and nothing is stored; the same file with a sheet name is stored", async () => {
    const rows = [HEADERS, line(), line({ No: "A-102", Name: "Lata Kushwaha" })];
    const file = await workbook({ Notes: [["Shop notes"], ["nothing here"]], Ledger: rows });

    const first = await api.upload(file, "book.xlsx");
    expect(first).toEqual({ status: 200, body: { needsSheet: true, sheets: ["Notes", "Ledger"] } });
    expect(db.imports).toEqual([]);
    expect(db.importSources).toEqual([]);

    const second = await api.upload(file, "book.xlsx", { sheetName: "Ledger" });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ sheetName: "Ledger", rowCount: 2 });
    expect(db.imports).toHaveLength(1);

    expect(await api.upload(file, "book.xlsx", { sheetName: "Nope" })).toMatchObject({ status: 422, body: { code: "SHEET_NOT_FOUND" } });
  });

  it(`the ${DAILY_UPLOAD_LIMIT + 1}th upload of the day is refused; a discarded import still counts; another shop is not affected`, async () => {
    const file = csv([line()]);
    const ids: string[] = [];
    for (let i = 0; i < DAILY_UPLOAD_LIMIT; i++) {
      const reply = await api.upload(file);
      expect(reply.status).toBe(201);
      ids.push(String(reply.body.importId));
    }
    expect(await api.upload(file)).toMatchObject({ status: 429, body: { code: "UPLOAD_LIMIT", limit: DAILY_UPLOAD_LIMIT } });

    expect((await api.discard(ids[0] ?? "")).status).toBe(200);
    expect((await api.upload(file)).status).toBe(429);
    expect(db.imports).toHaveLength(DAILY_UPLOAD_LIMIT);

    addShop("clerk_b", "user_b");
    session.clerkUserId = "clerk_b";
    expect((await api.upload(file)).status).toBe(201);
  });

  it("yesterday's uploads (IST) do not count", async () => {
    const file = csv([line()]);
    for (let i = 0; i < DAILY_UPLOAD_LIMIT; i++) await api.upload(file);
    for (const row of db.imports) row.createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    expect((await api.upload(file)).status).toBe(201);
  });
});
