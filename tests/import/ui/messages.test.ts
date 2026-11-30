// What the owner reads when a request fails: the server's own message when it
// sends one; a local text for codes it sends with a generic body; a fallback.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GENERIC_SERVER_TEXTS, readQueryString, toResult } from "../../../lib/import/ui/api";
import { FALLBACK_MESSAGE, LOCAL_MESSAGES, messageFor } from "../../../lib/import/ui/messages";

const ROOT = path.resolve(__dirname, "../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith(".ts") ? [full] : [];
  });
}

const response = (status: number, body: unknown) =>
  Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("toResult", () => {
  it("a 2xx is the data", async () => {
    expect(await toResult(response(200, { a: 1 }))).toEqual({ ok: true, status: 200, data: { a: 1 } });
  });

  it("keeps a real server message and drops a generic one", async () => {
    const real = await toResult(response(409, { error: "Only the latest import can be undone. Undo the newer import first.", code: "NOT_LATEST_IMPORT" }));
    expect(real).toMatchObject({ ok: false, status: 409, code: "NOT_LATEST_IMPORT", message: "Only the latest import can be undone. Undo the newer import first." });
    for (const text of GENERIC_SERVER_TEXTS) {
      expect(await toResult(response(409, { error: text, code: "CONFLICT" }))).toMatchObject({ code: "CONFLICT", message: null });
    }
  });

  it("no code: HTTP_<status>; not JSON: still a failure; thrown fetch: NETWORK", async () => {
    expect(await toResult(response(502, "<html>Bad gateway</html>"))).toMatchObject({ ok: false, status: 502, code: "HTTP_502", message: null });
    expect(await toResult(Promise.reject(new TypeError("Failed to fetch")))).toEqual({ ok: false, status: 0, code: "NETWORK", message: null, body: {} });
  });

  it("keeps extra fields for the screens (blockers, reasons)", async () => {
    const reasons = [{ code: "HAS_PAYMENTS", count: 1, message: "1 pledge has a payment." }];
    const result = await toResult(response(409, { error: "This import can no longer be undone.", code: "UNDO_BLOCKED", reasons }));
    expect(!result.ok && result.body.reasons).toEqual(reasons);
  });
});

describe("readQueryString", () => {
  it("only what differs from the route's defaults", () => {
    expect(readQueryString()).toBe("");
    expect(readQueryString({ kind: "PLEDGE", filter: "problems", page: 3, pageSize: 50 })).toBe("?kind=PLEDGE&filter=problems&page=3&pageSize=50");
    expect(readQueryString({ kind: "CUSTOMER", filter: "all", page: 1 })).toBe("?kind=CUSTOMER");
  });
});

describe("messageFor", () => {
  it("the server's own text wins", () => {
    expect(messageFor({ code: "CONFLICT", message: "Server says this", status: 409 })).toBe("Server says this");
  });

  it("a code sent with a generic body gets its local text", () => {
    expect(messageFor({ code: "LAST_ITEM", message: null, status: 409 })).toBe(LOCAL_MESSAGES.LAST_ITEM);
    expect(messageFor({ code: "NETWORK", message: null, status: 0 })).toBe(LOCAL_MESSAGES.NETWORK);
  });

  it("unknown codes fall back; an unknown 5xx says it is our side", () => {
    expect(messageFor({ code: "SOMETHING_NEW", message: null, status: 409 })).toBe(FALLBACK_MESSAGE);
    expect(messageFor({ code: "HTTP_502", message: null, status: 502 })).toBe(LOCAL_MESSAGES.SERVER_ERROR);
  });

  it("every code the import routes send with a generic body has a local text", () => {
    const files = [...sourceFiles(path.join(ROOT, "lib/import")), ...sourceFiles(path.join(ROOT, "app/api/import"))];
    const codes = new Set<string>();
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\b(?:conflict|badRequest)\("([A-Z_]+)"\)/g)) codes.add(match[1] ?? "");
      // Guard and route denials: deny(status, "Generic", "CODE")
      for (const match of text.matchAll(/deny\(\d+, "[^"]*", "([A-Z_]+)"\)/g)) codes.add(match[1] ?? "");
    }
    codes.add("VALIDATION"); // badRequest() with no argument
    expect(codes.size).toBeGreaterThan(15);
    const missing = [...codes].filter((code) => !LOCAL_MESSAGES[code]);
    expect(missing).toEqual([]);
  });
});
