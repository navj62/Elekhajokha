"use client";

// Mapping review: which column of the file feeds each field. The stored
// proposal is always used as it is; a proposal is asked for only when the
// import has none (so opening or refreshing this screen never makes a second
// AI call). Works fully without the AI: every field can be chosen by hand.

import { useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import StickyActions from "@/components/ui/StickyActions";
import { ThemedSelect } from "@/components/ui/ThemedSelect";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import type { FieldKey, Layout } from "@/lib/import/ai/fields";
import { importApi, type ApiFailure } from "@/lib/import/ui/api";
import { FIELD_LABELS, GROUP_LABELS, LAYOUT_LABELS, fieldsOf, isRequiredField, type FieldGroup } from "@/lib/import/ui/fieldLabels";
import { MAPPING_POLL_MS, answersLostByMappingChange, mappingAction, waitStep } from "@/lib/import/ui/mappingFlow";
import { LOCAL_MESSAGES, messageFor } from "@/lib/import/ui/messages";
import type { ColumnMapping, MappingConfirmBody, MappingProposal, MappingSource, Samples } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import { ErrorNote, InfoNote } from "./parts";

const NONE = "__none__";
const LOW_CONFIDENCE = 0.8;

type Draft = { layout: Layout; fields: Partial<Record<FieldKey, string | null>> };

function draftOf(mapping: ColumnMapping | null): Draft {
  const fields: Partial<Record<FieldKey, string | null>> = {};
  if (mapping) for (const [key, value] of Object.entries(mapping.fields)) fields[key as FieldKey] = value?.column ?? null;
  return { layout: mapping?.layout ?? "ROW_PER_PLEDGE", fields };
}

const SOURCE_TEXT: Record<MappingSource, string> = {
  AI: "Suggested automatically. Check each column before you continue.",
  CACHE: "The same columns as your last import of a file with these headings.",
  MANUAL: "Choose the column for each field yourself.",
};

const MANUAL_REASON: Record<string, string> = {
  AI_LIMIT: "Today's automatic suggestions are used up. Choose the column for each field yourself.",
  NOT_CONFIGURED: "Automatic suggestions are off. Choose the column for each field yourself.",
};
const MANUAL_REASON_OTHER = "Automatic suggestions are not available right now. Choose the column for each field yourself.";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export default function MappingReview({ ctx }: { ctx: FlowContext }) {
  const { importId, read, gate, reload } = ctx;
  const headers = read.source?.headers ?? [];
  const needsProposal = mappingAction(read) === "PROPOSE";

  const [draft, setDraft] = useState<Draft | null>(() => (needsProposal ? null : draftOf(read.mapping)));
  const [proposal, setProposal] = useState<{ source: MappingSource; mapping: ColumnMapping | null; reason?: string } | null>(() =>
    needsProposal ? null : { source: read.mappingSource ?? "MANUAL", mapping: read.mapping },
  );
  const [phase, setPhase] = useState<"proposing" | "waiting" | "ready">(needsProposal ? "proposing" : "ready");
  const [loadFailure, setLoadFailure] = useState<ApiFailure | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<FieldKey>>(new Set());
  const [samples, setSamples] = useState<Samples | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnLost, setWarnLost] = useState<number | null>(null);

  // Ask for a proposal only when none is stored. One request at a time through the gate.
  useEffect(() => {
    if (!needsProposal) return;
    let live = true;
    const apply = (next: MappingProposal) => {
      setProposal(next);
      setDraft(draftOf(next.mapping));
      setPhase("ready");
      reload();
    };
    (async () => {
      const started = Date.now();
      for (;;) {
        const result = await gate.run(() => importApi.proposeMapping(importId));
        if (!live) return;
        if (result === "busy") {
          await sleep(500);
          if (!live) return;
          continue;
        }
        if (result.ok) {
          apply(result.data);
          return;
        }
        if (result.code !== "MAPPING_IN_PROGRESS") {
          setLoadFailure(result);
          setPhase("ready");
          return;
        }
        // Another request (a refresh, another tab) is still waiting for the answer: read until it is stored.
        setPhase("waiting");
        for (;;) {
          await sleep(MAPPING_POLL_MS);
          if (!live) return;
          const latest = await importApi.read(importId);
          if (!live) return;
          if (!latest.ok) continue;
          const next = waitStep(latest.data, Date.now() - started);
          if (next === "USE_STORED") {
            apply({ source: latest.data.mappingSource ?? "MANUAL", mapping: latest.data.mapping });
            return;
          }
          if (next === "PROPOSE") break;
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [needsProposal, gate, importId, reload]);

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.samples(importId);
      if (live && result.ok) setSamples(result.data);
    })();
    return () => {
      live = false;
    };
  }, [importId]);

  if (phase !== "ready" || draft === null) {
    if (loadFailure) {
      return (
        <ErrorNote
          action={
            <button
              type="button"
              className={cn(btnSecondary, "px-4")}
              onClick={() => {
                setDraft(draftOf(null));
                setProposal({ source: "MANUAL", mapping: null });
              }}
            >
              Choose the columns myself
            </button>
          }
        >
          {messageFor(loadFailure)}
        </ErrorNote>
      );
    }
    return (
      <Card>
        <p role="status" className="flex items-center gap-3 p-5 text-[14px] font-semibold text-foreground lg:p-6">
          <Loader2 size={18} className="shrink-0 animate-spin text-primary" aria-hidden />
          {phase === "waiting" ? "Your columns are still being read in another window. This can take up to a minute." : "Reading your columns…"}
        </p>
      </Card>
    );
  }

  const samplesOf = (column: string | null | undefined) =>
    column ? (samples?.columns.find((entry) => entry.header === column)?.values ?? []) : [];

  const groups: FieldGroup[] = draft.layout === "CUSTOMERS_ONLY" ? ["customer"] : ["customer", "pledge", "item"];
  const questionFor = (field: FieldKey) => proposal?.mapping?.questions.find((q) => q.field === field);

  const setField = (field: FieldKey, column: string | null) => {
    setDraft((previous) => (previous ? { ...previous, fields: { ...previous.fields, [field]: column } } : previous));
    setTouched((previous) => new Set(previous).add(field));
    setError(null);
  };

  function body(): MappingConfirmBody {
    const fields: MappingConfirmBody["fields"] = {};
    const current = draft ?? draftOf(null);
    for (const group of ["customer", "pledge", "item"] as const) {
      for (const field of fieldsOf(group)) {
        // A customers-only file sends no pledge or item columns.
        fields[field] = groups.includes(group) ? (current.fields[field] ?? null) : null;
      }
    }
    return { layout: current.layout, fields };
  }

  async function confirm(skipWarning = false) {
    const next = body();
    if (!next.fields["customer.name"]) {
      setError(LOCAL_MESSAGES.NAME_REQUIRED ?? null);
      return;
    }
    const lost = answersLostByMappingChange(read.answers, read.mapping, read.mappingConfirmed, next);
    if (lost > 0 && !skipWarning) {
      setWarnLost(lost);
      return;
    }
    setWarnLost(null);
    setError(null);
    const result = await ctx.stageChange(() => importApi.confirmMapping(importId, next));
    if (!result) return;
    if (!result.ok) {
      if (result.code !== "CONFLICT") setError(messageFor(result));
      return;
    }
    ctx.goTo(result.data.openQuestions.length > 0 ? "questions" : "preview");
  }

  const reasonText =
    proposal?.source === "MANUAL" ? (proposal.reason ? (MANUAL_REASON[proposal.reason] ?? MANUAL_REASON_OTHER) : SOURCE_TEXT.MANUAL) : null;
  const columnOptions = [{ value: NONE, label: "Not in this file" }, ...headers.map((header) => ({ value: header, label: header }))];

  return (
    <>
      <Card title="Columns">
        <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
          <InfoNote>
            {reasonText ?? SOURCE_TEXT[proposal?.source ?? "MANUAL"]} The values under each choice come from the first rows of your
            file.
          </InfoNote>

          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-semibold text-foreground">
              How is the file laid out?
            </span>
            <ThemedSelect
              value={draft.layout}
              onChange={(value) => setDraft((previous) => (previous ? { ...previous, layout: value as Layout } : previous))}
              options={(Object.keys(LAYOUT_LABELS) as Layout[]).map((layout) => ({ value: layout, label: LAYOUT_LABELS[layout] }))}
            />
          </div>
        </div>
      </Card>

      {groups.map((group) => (
        <Card key={group} title={GROUP_LABELS[group]}>
          <ul className="flex flex-col divide-y divide-border px-5 pb-2 lg:px-6">
            {fieldsOf(group).map((field) => {
              const column = draft.fields[field] ?? null;
              const aiField = proposal?.mapping?.fields[field];
              const changed = touched.has(field) && (aiField?.column ?? null) !== column;
              const confidence = proposal?.source === "AI" && !changed && column !== null ? aiField?.confidence : undefined;
              const question = !changed ? questionFor(field) : undefined;
              const values = samplesOf(column);
              const chip = changed ? "You" : proposal?.source === "AI" ? "Suggested" : proposal?.source === "CACHE" ? "Saved" : null;
              return (
                <li key={field} className="flex flex-col gap-2 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-bold text-foreground">{FIELD_LABELS[field]}</span>
                    {isRequiredField(field) && <span className="text-[12px] font-semibold text-muted-foreground-subtle">Needed</span>}
                    {chip && column !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-bold text-muted-foreground">
                        {chip === "Suggested" && <Sparkles size={11} aria-hidden />} {chip}
                        {confidence !== undefined ? ` · ${Math.round(confidence * 100)}% sure` : ""}
                      </span>
                    )}
                  </div>
                  <ThemedSelect
                    value={column ?? NONE}
                    onChange={(value) => setField(field, value === NONE ? null : value)}
                    options={columnOptions}
                  />
                  {values.length > 0 && (
                    <p className="text-[12px] break-words text-muted-foreground">
                      For example: <span className="font-semibold text-foreground">{values.join(" · ")}</span>
                    </p>
                  )}
                  {(question || (confidence !== undefined && confidence < LOW_CONFIDENCE)) && (
                    <InfoNote tone="check">{question?.message ?? "Not sure about this column. Check it."}</InfoNote>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      ))}

      {error && <ErrorNote>{error}</ErrorNote>}

      <StickyActions contentMaxWidth={640}>
        <button type="button" className={cn(btnPrimary, "w-full lg:w-auto")} disabled={ctx.busy} onClick={() => confirm()}>
          {ctx.busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
          {ctx.busy ? "Reading the rows…" : "Use these columns"}
        </button>
      </StickyActions>

      <Sheet
        open={warnLost !== null}
        onOpenChange={(open) => {
          if (!open) setWarnLost(null);
        }}
        title="Change the columns?"
        footer={
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} onClick={() => setWarnLost(null)}>
              Keep the old columns
            </button>
            <button type="button" className={cn(btnPrimary, "flex-1")} onClick={() => confirm(true)} disabled={ctx.busy}>
              Change columns
            </button>
          </div>
        }
      >
        <p className="text-[14px] text-foreground">
          {warnLost === 1
            ? "1 answer you gave about this file's values will be asked again."
            : `${warnLost ?? 0} answers you gave about this file's values will be asked again.`}{" "}
          Your row changes and exclusions are kept.
        </p>
      </Sheet>
    </>
  );
}
