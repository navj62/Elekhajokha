"use client";

// One staged row in a sheet: every value editable (typed text, sent as typed;
// the server normalizes and re-stages), its problems on the field they belong
// to, row questions with their options (nothing pre-selected), exclude, and,
// for an item whose pledge number belongs to two customers, the pledge to put
// it in. The row is passed in fresh after every change, found by its reference.

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import { showToast } from "@/components/ui/Toast";
import { ThemedDatePicker } from "@/components/ui/ThemedDatePicker";
import { ThemedSelect } from "@/components/ui/ThemedSelect";
import { btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import type { FieldKey } from "@/lib/import/ai/fields";
import { importApi } from "@/lib/import/ui/api";
import { rowQuestionAction } from "@/lib/import/ui/answerOptions";
import { pickerValue } from "@/lib/import/ui/dates";
import { FIELD_LABELS, inputOf, type FieldInput } from "@/lib/import/ui/fieldLabels";
import { messageFor } from "@/lib/import/ui/messages";
import { bareField, cellText, editableFields, issuesByField, rowTitle, valueText } from "@/lib/import/ui/rowState";
import { labelKey } from "@/lib/import/stage/itemType";
import { EMPTY_DRAFTS, newTypeNames, typeOptions } from "@/lib/import/ui/itemTypeDrafts";
import type { ImportIssue, ItemTypeEntry, StageResponse, StagedRow } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import TypePicker from "./TypePicker";
import { ErrorNote, FieldLabel, InfoNote, OptionButton, inputClass } from "./parts";

const METAL_NAMES: Record<string, string> = { GOLD: "Gold", SILVER: "Silver" };

/** After a row's type was chosen: the note when its type and metal still need a purity on the Item types step. */
function purityLeft(reply: StageResponse, label: string, metal: unknown): string | null {
  const pairs = reply.openQuestions.find((question) => question.kind === "ITEM_SETUP")?.purityRows ?? [];
  const pair = pairs.find((entry) => labelKey(entry.itemType) === labelKey(label) && entry.metal === metal);
  return pair ? `Set the purity for ${pair.itemType} · ${METAL_NAMES[pair.metal] ?? pair.metal} on the Item types step.` : null;
}

const EMPTY = "";

const domId = (rowRef: string, field: string) => `edit-${rowRef.replace(":", "-")}-${field.replace(".", "-")}`;

/** The staged value as the text an edit starts from. */
function currentText(row: StagedRow, field: FieldKey): string {
  const key = bareField(field);
  const staged = row.data.values[key];
  if (staged !== undefined && staged !== null && staged !== "") return valueText(staged);
  return cellText(row.raw[key]);
}

/** A select's option for the staged value (enums, words and booleans read the same). */
function selectValue(input: Extract<FieldInput, { kind: "select" }>, current: string): string {
  const wanted = current.trim().toUpperCase();
  const found = input.options.find((option) => option.value.toUpperCase() === wanted || option.label.toUpperCase() === wanted);
  return found?.value ?? EMPTY;
}

function IssueList({
  ctx,
  row,
  issues,
  onEditField,
}: {
  ctx: FlowContext;
  row: StagedRow;
  issues: ImportIssue[];
  onEditField: (field: FieldKey) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  if (issues.length === 0) return null;

  async function choose(issue: ImportIssue, option: string) {
    const action = rowQuestionAction(row.data.rowRef, issue, option);
    if (!action) return;
    if ("editField" in action) {
      onEditField(action.editField);
      return;
    }
    setError(null);
    const result = await ctx.stageChange(() => importApi.answerRow(ctx.importId, action.send));
    if (result && !result.ok && result.code !== "CONFLICT") setError(messageFor(result));
  }

  return (
    <div className="flex flex-col gap-2">
      {issues.map((issue, at) =>
        issue.kind === "check" ? (
          <InfoNote key={at} tone="check">
            <span className="font-bold">Needs your check: </span>
            {issue.message}
          </InfoNote>
        ) : issue.kind === "question" ? (
          <div key={at} className="flex flex-col gap-2 rounded-[12px] bg-risk-medium-surface p-3 text-risk-medium-foreground">
            <p className="text-[13px] font-semibold">{issue.message}</p>
            <div className="flex flex-wrap gap-2">
              {(issue.options ?? []).map((option) => (
                <OptionButton key={option} onClick={() => choose(issue, option)} disabled={ctx.busy}>
                  {option}
                </OptionButton>
              ))}
            </div>
          </div>
        ) : (
          <p key={at} className="flex items-start gap-1.5 text-[13px] font-semibold text-risk-critical-foreground">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span className="break-words">{issue.message}</span>
          </p>
        ),
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

function EntityEditor({ ctx, row, list, heading }: { ctx: FlowContext; row: StagedRow; list: readonly ItemTypeEntry[]; heading?: string }) {
  const [edits, setEdits] = useState<Partial<Record<FieldKey, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A type chosen on this row whose type and metal have no purity yet: set it on the Item types step (A11).
  const [purityNote, setPurityNote] = useState<string | null>(null);
  const options = typeOptions(list, newTypeNames([], EMPTY_DRAFTS, list));
  const byField = issuesByField(row);
  const linked = row.kind === "CUSTOMER" && Boolean(row.data.link);
  const fields = editableFields(row.kind);

  const changed = fields.filter((field) => edits[field] !== undefined && edits[field] !== currentText(row, field));

  const focusField = (field: FieldKey) => {
    document.getElementById(domId(row.data.rowRef, field))?.focus();
  };

  async function save() {
    if (changed.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    for (const field of changed) {
      const text = edits[field] ?? "";
      const result = await ctx.stageChange(() =>
        importApi.editRow(ctx.importId, { rowRef: row.data.rowRef, field, value: text.trim() === "" ? null : text }),
      );
      if (!result) break;
      if (!result.ok) {
        if (result.code !== "CONFLICT") setError(messageFor(result));
        break;
      }
      if (field === "item.itemType") setPurityNote(purityLeft(result.data, text, row.data.values.metalType));
      setEdits((previous) => {
        const next = { ...previous };
        delete next[field];
        return next;
      });
    }
    setSaving(false);
  }

  const general = byField.get("") ?? [];

  /** Back to the type the row's line has on the Item types step. */
  async function backToStepChoice() {
    setError(null);
    setPurityNote(null);
    const result = await ctx.stageChange(() => importApi.editRow(ctx.importId, { rowRef: row.data.rowRef, field: "item.itemType", reset: true }));
    if (result && !result.ok && result.code !== "CONFLICT") setError(messageFor(result));
  }

  return (
    <section className="flex flex-col gap-4">
      {heading && <h3 className="text-[15px] font-bold text-foreground">{heading}</h3>}
      {row.data.notice && <InfoNote>{row.data.notice}</InfoNote>}
      <IssueList ctx={ctx} row={row} issues={general} onEditField={focusField} />

      {!linked && (
        <ul className="flex flex-col gap-4">
          {fields.map((field) => {
            const input = inputOf(field);
            const current = currentText(row, field);
            const text = edits[field] ?? current;
            const raw = cellText(row.raw[bareField(field)]);
            const issues = byField.get(field) ?? [];
            const id = domId(row.data.rowRef, field);
            const set = (next: string) => setEdits((previous) => ({ ...previous, [field]: next }));
            return (
              <li key={field} className="flex flex-col gap-1.5">
                <FieldLabel htmlFor={input.kind === "select" || input.kind === "itemType" || input.kind === "date" ? undefined : id}>
                  {FIELD_LABELS[field]}
                </FieldLabel>
                {input.kind === "date" ? (
                  <ThemedDatePicker value={pickerValue(text)} onChange={set} />
                ) : input.kind === "select" ? (
                  <ThemedSelect value={selectValue(input, text)} onChange={set} options={input.options} placeholder="Not set" />
                ) : input.kind === "itemType" ? (
                  <div className="flex flex-col gap-2">
                    {row.data.ownType && (
                      <span className="self-start rounded-full bg-muted px-2 py-0.5 text-[11px] font-bold text-muted-foreground">Set on this row</span>
                    )}
                    <TypePicker
                      label={FIELD_LABELS[field]}
                      value={options.some((option) => labelKey(option.label) === labelKey(text)) ? text : ""}
                      options={options}
                      disabled={ctx.busy}
                      invalid={issues.some((issue) => issue.kind === "error")}
                      onChange={set}
                    />
                    <div className="flex flex-wrap gap-x-4">
                      {row.data.ownType && (
                        <button type="button" className="min-h-11 text-[13px] font-semibold underline" disabled={ctx.busy} onClick={() => backToStepChoice()}>
                          Use the Item types step&apos;s choice
                        </button>
                      )}
                      <button type="button" className="min-h-11 text-[13px] font-semibold underline" onClick={() => ctx.goTo("itemTypes")}>
                        Edit item types
                      </button>
                    </div>
                    {purityNote && (
                      <InfoNote tone="check">
                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {purityNote}
                          <button type="button" className="min-h-11 font-semibold underline" onClick={() => ctx.goTo("itemTypes")}>
                            Go to item types
                          </button>
                        </span>
                      </InfoNote>
                    )}
                  </div>
                ) : (
                  <input
                    id={id}
                    className={cn(inputClass, issues.some((issue) => issue.kind === "error") && "border-risk-critical")}
                    inputMode={input.kind === "decimal" ? "decimal" : input.kind === "tel" ? "tel" : undefined}
                    autoComplete="off"
                    value={text}
                    maxLength={500}
                    aria-invalid={issues.some((issue) => issue.kind === "error") || undefined}
                    onChange={(event) => set(event.target.value)}
                  />
                )}
                {raw !== "" && raw !== current && (
                  <p className="text-[12px] break-words text-muted-foreground-subtle">In the file: {raw}</p>
                )}
                <IssueList ctx={ctx} row={row} issues={issues} onEditField={focusField} />
              </li>
            );
          })}
        </ul>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}
      {!linked && (
        <button type="button" className={cn(btnPrimary, "self-start")} disabled={changed.length === 0 || ctx.busy} onClick={save}>
          {saving ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
          {changed.length === 0 ? "Save changes" : `Save ${changed.length} ${changed.length === 1 ? "change" : "changes"}`}
        </button>
      )}
    </section>
  );
}

const EXCLUDE_TEXT: Record<StagedRow["kind"], { button: string; warning: string }> = {
  CUSTOMER: {
    button: "Exclude this customer",
    warning: "Their pledges in this file are excluded too. You can include them again under Excluded.",
  },
  PLEDGE: {
    button: "Exclude this pledge",
    warning: "Its items are excluded too. If it is the customer's only pledge, the customer is left out as well.",
  },
  ITEM: { button: "Exclude this item", warning: "Only this item is left out; the rest of the pledge stays." },
  UNPLACED_ITEM: { button: "Exclude this row", warning: "This item is left out of the import." },
};

function ExcludeButton({ ctx, row, onExcluded }: { ctx: FlowContext; row: StagedRow; onExcluded: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = EXCLUDE_TEXT[row.kind];

  async function exclude() {
    setError(null);
    const result = await ctx.stageChange(() => importApi.excludeRow(ctx.importId, { action: "exclude", rowRef: row.data.rowRef }));
    if (!result) return;
    if (!result.ok) {
      if (result.code !== "CONFLICT") setError(messageFor(result));
      return;
    }
    setConfirming(false);
    onExcluded();
  }

  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <div className="flex flex-col gap-2 rounded-[12px] bg-card-alt p-3">
          <p className="text-[13px] text-foreground">{text.warning}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnSecondary} onClick={() => setConfirming(false)} disabled={ctx.busy}>
              Cancel
            </button>
            <button type="button" className={btnPrimary} onClick={exclude} disabled={ctx.busy}>
              {text.button}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={cn(btnSecondary, "self-start")} onClick={() => setConfirming(true)} disabled={ctx.busy}>
          {text.button}
        </button>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

function PlaceItem({ ctx, row }: { ctx: FlowContext; row: StagedRow }) {
  const candidates = row.data.candidates ?? [];
  const [target, setTarget] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);

  async function place() {
    if (target === EMPTY) return;
    setError(null);
    const result = await ctx.stageChange(() => importApi.placeRow(ctx.importId, { rowRef: row.data.rowRef, pledgeRowRef: target }));
    if (!result) return;
    if (!result.ok) {
      if (result.code !== "CONFLICT") setError(messageFor(result));
      return;
    }
    showToast("The item was put into the pledge.");
  }

  if (candidates.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 rounded-[16px] border border-border bg-card-alt p-4">
      <h3 className="text-[15px] font-bold text-foreground">Which pledge does this item belong to?</h3>
      <p className="text-[12px] text-muted-foreground">
        Pledge number {row.pledgeRef ?? ""} is used by more than one customer in the file. Look at these rows in your file to decide.
      </p>
      <ThemedSelect
        value={target}
        onChange={setTarget}
        placeholder="Choose a pledge"
        options={candidates.map((candidate) => ({
          value: candidate.rowRef,
          label: `Pledge from file row ${candidate.rowRef.split(":")[1] ?? ""}`,
        }))}
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      <button type="button" className={cn(btnPrimary, "self-start")} disabled={target === EMPTY || ctx.busy} onClick={place}>
        Put it in this pledge
      </button>
    </section>
  );
}

export default function RowSheet({
  ctx,
  row,
  list,
  onClose,
  refreshing,
}: {
  ctx: FlowContext;
  row: StagedRow;
  /** The shared item type list (D3). */
  list: readonly ItemTypeEntry[];
  onClose: () => void;
  refreshing: boolean;
}) {
  const excluded = () => {
    onClose();
    showToast("Excluded. You can include it again under Excluded.");
  };
  const items = row.items ?? [];

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={rowTitle(row)}
      description={`File ${row.data.rowNumbers.length === 1 ? "row" : "rows"} ${row.data.rowNumbers.join(", ")}`}
    >
      <div className={cn("flex flex-col gap-6", refreshing && "opacity-70")}>
        {(ctx.busy || refreshing) && (
          <p role="status" className="flex items-center gap-2 text-[13px] font-semibold text-muted-foreground">
            <Loader2 size={15} className="animate-spin" aria-hidden /> Updating…
          </p>
        )}
        {row.kind === "UNPLACED_ITEM" && <PlaceItem key={`place-${row.data.rowRef}`} ctx={ctx} row={row} />}
        <EntityEditor key={row.data.rowRef} ctx={ctx} row={row} list={list} heading={row.kind === "PLEDGE" ? "Pledge" : undefined} />
        {items.map((item, at) => (
          <div key={item.data.rowRef} className="flex flex-col gap-4 border-t border-border pt-5">
            <EntityEditor
              key={item.data.rowRef}
              ctx={ctx}
              row={item}
              list={list}
              heading={`Item ${at + 1} of ${items.length} · file row ${item.rowNumber}`}
            />
            {items.length > 1 && <ExcludeButton ctx={ctx} row={item} onExcluded={() => showToast("The item was excluded.")} />}
          </div>
        ))}
        <div className="border-t border-border pt-5">
          <ExcludeButton ctx={ctx} row={row} onExcluded={excluded} />
        </div>
      </div>
    </Sheet>
  );
}
