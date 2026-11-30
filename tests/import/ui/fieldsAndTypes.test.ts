// Field labels and edit inputs, and the client's view of the server's JSON
// shapes. The type checks run under `tsc --noEmit` (tests are type-checked):
// if a server type changes, this file stops compiling.

import { describe, expect, expectTypeOf, it } from "vitest";
import { FIELD_KEYS } from "../../../lib/import/ai/fields";
import type { ChunkResult, CommitCounts as ServerCommitCounts, CommitProgress as ServerProgress } from "../../../lib/import/commit/store";
import type { SourceMeta as ServerSourceMeta, StagedSummary, StoredRowData } from "../../../lib/import/review/restage";
import { detectMetal } from "../../../lib/import/stage/metal";
import { readCompounding, readStatusWord } from "../../../lib/import/stage/status";
import { CustomerImportSchema } from "../../../lib/import/targetSchema";
import { FIELD_INPUTS, FIELD_LABELS, inputOf } from "../../../lib/import/ui/fieldLabels";
import type { ChunkReply, CommitCounts, CommitProgress, RowData, SourceMeta, StageSummary } from "../../../lib/import/ui/types";

describe("field labels", () => {
  it("every target field has a short, distinct label", () => {
    const labels = FIELD_KEYS.map((key) => FIELD_LABELS[key]);
    expect(labels.every((label) => label.length > 0 && label.length <= 40)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("select values are words the staging engine reads", () => {
    const options = (key: keyof typeof FIELD_INPUTS) => {
      const input = inputOf(key);
      return input.kind === "select" ? input.options.map((option) => option.value) : [];
    };
    expect(options("pledge.status").map(readStatusWord)).toEqual(["ACTIVE", "RELEASED", "SOLD"]);
    expect(options("pledge.compoundingDuration").map(readCompounding)).toEqual(["MONTHLY", "HALFYEARLY", "YEARLY"]);
    expect(options("item.metalType").map((value) => detectMetal(value))).toEqual(["GOLD", "SILVER"]);
    for (const gender of options("customer.gender")) {
      const parsed = CustomerImportSchema.safeParse({ customerRef: "asha", name: "Asha", region: "Indore", address: "Main road", gender });
      expect(parsed.success, gender).toBe(true);
    }
    expect(options("pledge.allowCompounding")).toEqual(["Yes", "No"]);
  });
});

describe("client types match the server's", () => {
  it("stage summary, source, row data and commit shapes", () => {
    expectTypeOf<StagedSummary>().toMatchTypeOf<StageSummary>();
    expectTypeOf<StageSummary>().toMatchTypeOf<StagedSummary>();
    expectTypeOf<ServerSourceMeta>().toMatchTypeOf<SourceMeta>();
    expectTypeOf<StoredRowData>().toMatchTypeOf<RowData>();
    expectTypeOf<ServerCommitCounts>().toEqualTypeOf<CommitCounts>();
    expectTypeOf<ServerProgress>().toEqualTypeOf<CommitProgress>();
    expectTypeOf<ChunkResult>().toMatchTypeOf<ChunkReply>();
  });
});
