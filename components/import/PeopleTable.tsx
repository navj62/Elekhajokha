"use client";

// Possible duplicate people: a name written with different towns, addresses or
// mobiles (same person or different people?), or a name that matches a
// customer the shop already has (link or create new). Nothing is pre-selected.
// "Set all remaining lines" is an explicit owner choice that only fills the
// undecided same/different lines; "Same person" first lists the names it will
// merge. Nothing is saved until Save.

import { useState } from "react";
import Sheet from "@/components/ui/Sheet";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi } from "@/lib/import/ui/api";
import { buildPeoplePatch, bulkFill, bulkTargets, isExistingLine, type PersonDraft } from "@/lib/import/ui/answerOptions";
import { messageFor } from "@/lib/import/ui/messages";
import type { FileQuestion } from "@/lib/import/ui/types";
import type { DuplicatePersonRow } from "@/lib/import/stage/types";
import type { FlowContext } from "./ImportFlow";
import { ErrorNote, OptionButton } from "./parts";

const DIFFERS_TEXT: Record<DuplicatePersonRow["differs"], string> = {
  region: "Written with different towns",
  address: "Written with different addresses",
  mobile: "Written with different mobile numbers",
  existing: "Already one of your customers",
};

export default function PeopleTable({ ctx, question }: { ctx: FlowContext; question: FileQuestion }) {
  const rows = question.peopleRows ?? [];
  const [drafts, setDrafts] = useState<Record<string, PersonDraft>>({});
  const [confirmSame, setConfirmSame] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = bulkTargets(rows, drafts);
  const { patch, filled } = buildPeoplePatch(rows, drafts);

  const decide = (subject: string, draft: PersonDraft) => {
    setError(null);
    setDrafts((previous) => ({ ...previous, [subject]: draft }));
  };

  async function save() {
    if (filled === 0) return;
    setError(null);
    const result = await ctx.stageChange(() => importApi.answers(ctx.importId, patch));
    if (result && !result.ok && result.code !== "CONFLICT") setError(messageFor(result));
  }

  return (
    <Card title="Possible duplicate people">
      <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
        <p className="text-[13px] text-muted-foreground">
          Decide for each name whether the rows are one person. Until you decide, rows with the same name and town stay one customer,
          and names in different towns stay separate.
        </p>

        {targets.length > 0 && (
          <div className="flex flex-col gap-2 rounded-[16px] bg-card-alt p-3">
            <span className="text-[13px] font-semibold text-foreground">
              Set the {targets.length.toLocaleString("en-IN")} undecided {targets.length === 1 ? "line" : "lines"} to:
            </span>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className={btnSecondary} disabled={ctx.busy} onClick={() => setConfirmSame(true)}>
                Same person
              </button>
              <button type="button" className={btnSecondary} disabled={ctx.busy} onClick={() => setDrafts(bulkFill(rows, drafts, false).drafts)}>
                Different people
              </button>
            </div>
            <p className="text-[12px] text-muted-foreground-subtle">Lines that match an existing customer are not changed. Nothing is saved until you press Save.</p>
          </div>
        )}

        <ul className="flex flex-col gap-3">
          {rows.map((row) => {
            const draft = drafts[row.subject];
            return (
              <li key={row.subject} className="flex flex-col gap-3 rounded-[16px] border border-border bg-card-alt p-4">
                <div>
                  <p className="text-[15px] font-bold break-words text-foreground">{row.name}</p>
                  <p className="text-[12px] text-muted-foreground-subtle">
                    {DIFFERS_TEXT[row.differs]} · {row.rowCount.toLocaleString("en-IN")} {row.rowCount === 1 ? "row" : "rows"}
                  </p>
                  {!isExistingLine(row) && row.values.length > 0 && (
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {row.values.map((value, at) => (
                        <li key={`${at}-${value}`} className="rounded-full bg-card px-2.5 py-1 text-[12px] font-semibold break-all text-foreground">
                          {value}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {isExistingLine(row) ? (
                  <div className="flex flex-col gap-2" role="group" aria-label={`What to do with ${row.name}`}>
                    {(row.existing ?? []).map((entry) => (
                      <OptionButton
                        key={entry.customerId}
                        selected={draft !== undefined && "link" in draft && draft.link === entry.customerId}
                        disabled={ctx.busy}
                        onClick={() => decide(row.subject, { link: entry.customerId })}
                      >
                        Link to your customer {row.name} ({entry.region})
                      </OptionButton>
                    ))}
                    <OptionButton
                      selected={draft !== undefined && "create" in draft}
                      disabled={ctx.busy}
                      onClick={() => decide(row.subject, { create: true })}
                    >
                      Create a new customer
                    </OptionButton>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2" role="group" aria-label={`Is ${row.name} one person?`}>
                    <OptionButton
                      selected={draft !== undefined && "same" in draft && draft.same}
                      disabled={ctx.busy}
                      onClick={() => decide(row.subject, { same: true })}
                    >
                      Same person
                    </OptionButton>
                    <OptionButton
                      selected={draft !== undefined && "same" in draft && !draft.same}
                      disabled={ctx.busy}
                      onClick={() => decide(row.subject, { same: false })}
                    >
                      Different people
                    </OptionButton>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {error && <ErrorNote>{error}</ErrorNote>}

        <button type="button" className={cn(btnPrimary, "self-start")} disabled={filled === 0 || ctx.busy} onClick={save}>
          {filled === 0 ? "Save decisions" : `Save decisions (${filled.toLocaleString("en-IN")})`}
        </button>
      </div>

      <Sheet
        open={confirmSame}
        onOpenChange={setConfirmSame}
        title="Treat these as one person each?"
        description={`${targets.length.toLocaleString("en-IN")} ${targets.length === 1 ? "name" : "names"}: all rows of each name become one customer.`}
        footer={
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} onClick={() => setConfirmSame(false)}>
              Cancel
            </button>
            <button
              type="button"
              className={cn(btnPrimary, "flex-1")}
              onClick={() => {
                setDrafts(bulkFill(rows, drafts, true).drafts);
                setConfirmSame(false);
              }}
            >
              Set to Same person
            </button>
          </div>
        }
      >
        <ul className="flex flex-col gap-1.5 text-[14px] text-foreground">
          {targets.map((row) => (
            <li key={row.subject} className="break-words">
              <span className="font-semibold">{row.name}</span>
              <span className="text-muted-foreground"> · {row.values.join(" / ")}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[13px] text-muted-foreground">Nothing is saved yet. You can still change any line before you press Save.</p>
      </Sheet>
    </Card>
  );
}
