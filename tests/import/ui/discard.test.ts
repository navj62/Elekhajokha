// Discard on the imports list and the flow screen: offered only where the
// DELETE route allows it, with the owner's wording, and the reply turned into
// what the screen does (close and toast, or show why and re-read).

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { OPEN_STATUSES } from "@/lib/import/review/store";
import type { ApiFailure } from "@/lib/import/ui/api";
import { DISCARDABLE_STATUSES, DISCARD_TEXTS, canDiscard, discardOutcome } from "@/lib/import/ui/discard";
import { LOCAL_MESSAGES } from "@/lib/import/ui/messages";
import type { ImportStatus } from "@/lib/import/ui/types";

const ALL_STATUSES: ImportStatus[] = ["UPLOADED", "MAPPED", "IN_REVIEW", "COMMITTING", "COMMITTED", "FAILED", "UNDONE", "DISCARDED"];

const failure = (status: number, code: string, message: string | null = null): ApiFailure => ({ ok: false, status, code, message, body: {} });

describe("canDiscard", () => {
  it("is offered exactly for the statuses the DELETE route accepts", () => {
    expect([...DISCARDABLE_STATUSES].sort()).toEqual([...OPEN_STATUSES].sort());
    for (const status of ALL_STATUSES) expect(canDiscard(status)).toBe((OPEN_STATUSES as string[]).includes(status));
  });

  it("is never offered once importing has started, or after", () => {
    for (const status of ["COMMITTING", "COMMITTED", "FAILED", "UNDONE", "DISCARDED"] as const) expect(canDiscard(status)).toBe(false);
  });
});

describe("DISCARD_TEXTS", () => {
  it("uses the owner's confirmation wording", () => {
    expect(DISCARD_TEXTS.title).toBe("Discard this import?");
    expect(DISCARD_TEXTS.body).toBe("Its uploaded data and your answers are deleted. Nothing has been added to your customers or loans.");
    expect(DISCARD_TEXTS.done).toBe("Import discarded.");
  });
});

describe("discardOutcome", () => {
  it("a 200 is done", () => {
    expect(discardOutcome({ ok: true, status: 200, data: { status: "DISCARDED" } })).toEqual({ kind: "done" });
  });

  it("409 NOT_OPEN (it started importing meanwhile): the local text for the generic body, and re-read", () => {
    expect(discardOutcome(failure(409, "NOT_OPEN"))).toEqual({ kind: "refused", message: LOCAL_MESSAGES.NOT_OPEN, refresh: true });
  });

  it("404 (already discarded elsewhere): says so, and re-read", () => {
    expect(discardOutcome(failure(404, "NOT_FOUND"))).toEqual({ kind: "refused", message: LOCAL_MESSAGES.NOT_FOUND, refresh: true });
  });

  it("the server's own message is shown when it sends one", () => {
    const outcome = discardOutcome(failure(409, "SOMETHING_NEW", "This import is being imported now."));
    expect(outcome).toEqual({ kind: "refused", message: "This import is being imported now.", refresh: true });
  });

  it("a network error or a 5xx keeps the import as it is: retry is possible, nothing to re-read", () => {
    expect(discardOutcome(failure(0, "NETWORK"))).toEqual({ kind: "refused", message: LOCAL_MESSAGES.NETWORK, refresh: false });
    expect(discardOutcome(failure(500, "SERVER_ERROR"))).toEqual({ kind: "refused", message: LOCAL_MESSAGES.SERVER_ERROR, refresh: false });
  });
});
