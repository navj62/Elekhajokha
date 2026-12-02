"use client";

// File-wide questions, one at a time, then the Possible duplicate people
// table, saved with one button. Owner rule: nothing is pre-selected. Item
// types, their metal and purity are settled on their own step, next.

import { useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi } from "@/lib/import/ui/api";
import {
  buildFileAnswer,
  optionsOf,
  typedValueProblem,
  valueNeededFor,
  type TypedValues,
} from "@/lib/import/ui/answerOptions";
import { messageFor } from "@/lib/import/ui/messages";
import { hasItemTypesStep } from "@/lib/import/ui/steps";
import type { FileQuestion } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import PeopleTable from "./PeopleTable";
import { ErrorNote, FieldLabel, InfoNote, OptionButton, inputClass } from "./parts";

const isTable = (q: FileQuestion) => q.kind === "ITEM_SETUP" || q.kind === "DUPLICATE_PEOPLE";

export default function QuestionsStep({ ctx }: { ctx: FlowContext }) {
  const stage = ctx.read.stage;
  const [index, setIndex] = useState(0);
  if (!stage) return null;

  const plain = stage.openQuestions.filter((q) => !isTable(q));
  const itemSetup = stage.openQuestions.find((q) => q.kind === "ITEM_SETUP");
  const people = stage.openQuestions.find((q) => q.kind === "DUPLICATE_PEOPLE");
  const current = plain[Math.min(index, Math.max(0, plain.length - 1))];
  const position = current ? plain.indexOf(current) : 0;
  const { counts } = stage;
  // Next comes the Item types step when the file has items; else the preview.
  const next = hasItemTypesStep(stage) ? ({ step: "itemTypes", label: "Next: item types" } as const) : ({ step: "preview", label: "Go to preview" } as const);

  return (
    <>
      <section className="flex flex-col gap-3 rounded-[24px] border border-border bg-card p-4 lg:p-6">
        <p className="text-[16px] font-bold text-foreground">
          {counts.steps === 0
            ? "No questions left."
            : `${counts.steps.toLocaleString("en-IN")} ${counts.steps === 1 ? "step" : "steps"} left · ${counts.decisions.toLocaleString("en-IN")} ${
                counts.decisions === 1 ? "decision" : "decisions"
              }`}
        </p>
        {counts.rowQuestions > 0 && (
          <p className="text-[13px] text-muted-foreground">
            {counts.rowQuestions.toLocaleString("en-IN")} {counts.rowQuestions === 1 ? "question sits" : "questions sit"} on single rows: answer
            {counts.rowQuestions === 1 ? " it" : " them"} in the preview.
          </p>
        )}
        {itemSetup && (
          <p className="text-[13px] text-muted-foreground">
            Item types: {itemSetup.decisions.toLocaleString("en-IN")} {itemSetup.decisions === 1 ? "decision" : "decisions"} left on the Item types step.
          </p>
        )}
        {stage.notices.map((notice) => (
          <InfoNote key={notice.kind}>{notice.message}</InfoNote>
        ))}
        <button type="button" className={cn(btnSecondary, "self-start")} onClick={() => ctx.goTo(next.step)}>
          {next.label} <ArrowRight size={15} aria-hidden />
        </button>
      </section>

      {current && (
        <Card
          title={`Question ${position + 1} of ${plain.length}`}
          aside={
            plain.length > 1 ? (
              <div className="flex gap-1">
                <button
                  type="button"
                  aria-label="Previous question"
                  className="inline-flex size-11 items-center justify-center rounded-full border border-border bg-card hover:bg-accent disabled:opacity-40"
                  disabled={position === 0}
                  onClick={() => setIndex(position - 1)}
                >
                  <ChevronLeft size={18} aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Next question"
                  className="inline-flex size-11 items-center justify-center rounded-full border border-border bg-card hover:bg-accent disabled:opacity-40"
                  disabled={position >= plain.length - 1}
                  onClick={() => setIndex(position + 1)}
                >
                  <ChevronRight size={18} aria-hidden />
                </button>
              </div>
            ) : undefined
          }
        >
          <PlainQuestion key={current.id} ctx={ctx} question={current} />
        </Card>
      )}

      {people && <PeopleTable key="people" ctx={ctx} question={people} />}

      {plain.length === 0 && !people && (
        <button type="button" className={cn(btnPrimary, "self-start")} onClick={() => ctx.goTo(next.step)}>
          {next.label} <ArrowRight size={15} aria-hidden />
        </button>
      )}
    </>
  );
}

function PlainQuestion({ ctx, question }: { ctx: FlowContext; question: FileQuestion }) {
  const options = optionsOf(question);
  const [choice, setChoice] = useState<string | null>(null);
  const [values, setValues] = useState<TypedValues>({});
  const [error, setError] = useState<string | null>(null);
  const need = valueNeededFor(question, choice);
  const canSend = question.kind === "MISSING_RATE" || choice !== null;

  async function save() {
    const problem = typedValueProblem(need, values);
    if (problem) {
      setError(problem);
      return;
    }
    const patch = buildFileAnswer(question, choice, values);
    if (!patch) {
      setError("Choose an answer first.");
      return;
    }
    setError(null);
    const result = await ctx.stageChange(() => importApi.answers(ctx.importId, patch));
    if (result && !result.ok && result.code !== "CONFLICT") setError(messageFor(result));
  }

  return (
    <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
      <div>
        <p className="text-[15px] font-semibold text-foreground">{question.message}</p>
        {question.rowCount > 0 && (
          <p className="mt-1 text-[12px] text-muted-foreground-subtle">
            Affects {question.rowCount.toLocaleString("en-IN")} {question.rowCount === 1 ? "row" : "rows"}
          </p>
        )}
      </div>

      {options.length > 0 && (
        <div className="flex flex-col gap-2" role="group" aria-label={question.message}>
          {options.map((option) => (
            <OptionButton key={option} selected={choice === option} onClick={() => setChoice(option)} disabled={ctx.busy}>
              {option}
            </OptionButton>
          ))}
        </div>
      )}

      {need?.kind === "text" && (
        <div className="flex flex-col gap-1.5">
          <FieldLabel htmlFor={`${question.id}-text`}>{need.label}</FieldLabel>
          <input
            id={`${question.id}-text`}
            className={inputClass}
            maxLength={need.max}
            value={values.text ?? ""}
            onChange={(event) => setValues({ ...values, text: event.target.value })}
          />
        </div>
      )}
      {need?.kind === "decimal" && (
        <div className="flex flex-col gap-1.5">
          <FieldLabel htmlFor={`${question.id}-rate`} hint="Percent per year, for example 24">
            {need.label}
          </FieldLabel>
          <input
            id={`${question.id}-rate`}
            className={inputClass}
            inputMode="decimal"
            autoComplete="off"
            value={values.text ?? ""}
            onChange={(event) => setValues({ ...values, text: event.target.value })}
          />
        </div>
      )}
      {need?.kind === "purityDefault" && (
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${question.id}-gold`} hint="Percent, e.g. 91.6">
              Gold purity
            </FieldLabel>
            <input
              id={`${question.id}-gold`}
              className={inputClass}
              inputMode="decimal"
              autoComplete="off"
              value={values.gold ?? ""}
              onChange={(event) => setValues({ ...values, gold: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${question.id}-silver`} hint="Percent, e.g. 80">
              Silver purity
            </FieldLabel>
            <input
              id={`${question.id}-silver`}
              className={inputClass}
              inputMode="decimal"
              autoComplete="off"
              value={values.silver ?? ""}
              onChange={(event) => setValues({ ...values, silver: event.target.value })}
            />
          </div>
        </div>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}

      <button type="button" className={cn(btnPrimary, "self-start")} disabled={!canSend || ctx.busy} onClick={save}>
        Save answer
      </button>
    </div>
  );
}
