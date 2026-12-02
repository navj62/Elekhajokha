"use client";

// One import, from choosing columns to the summary. The import's status picks
// the step (`?step=` is honoured only where the status allows it). Every change
// goes through this page's MutationGate: one at a time, controls disabled and
// "Updating…" shown while the server re-stages. A 409 CONFLICT reloads the
// import; it is announced only when it came from somewhere else.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FileUp, Trash2 } from "lucide-react";
import { showToast } from "@/components/ui/Toast";
import Sheet from "@/components/ui/Sheet";
import { StatusBadge } from "@/components/ui/DataTable";
import { btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { importApi, type ApiFailure, type ApiResult } from "@/lib/import/ui/api";
import { DISCARD_TEXTS, canDiscard } from "@/lib/import/ui/discard";
import { messageFor } from "@/lib/import/ui/messages";
import { MutationGate } from "@/lib/import/ui/mutationGate";
import { IMPORT_STATUS_LABELS } from "@/lib/import/ui/statusLabels";
import { PREVIEW_LOCKED_TEXT, STEP_LABELS, allowedSteps, canOpen, itemTypesOpen, plainQuestions, resolveStep, type Step } from "@/lib/import/ui/steps";
import type { ImportRead, StageResponse, StageSummary } from "@/lib/import/ui/types";
import CommitPanel from "./CommitPanel";
import DiscardFlow from "./DiscardFlow";
import ItemTypesStep from "./ItemTypesStep";
import MappingReview from "./MappingReview";
import PreviewStep from "./PreviewStep";
import QuestionsStep from "./QuestionsStep";
import SummaryStep from "./SummaryStep";
import { ErrorNote, HeaderBand, PageShell, Updating } from "./parts";

/** What every step gets from the page. */
export type FlowContext = {
  importId: string;
  read: ImportRead;
  gate: MutationGate;
  busy: boolean;
  /** Runs a change that re-stages the import; applies the new summary. Null when another change is running. */
  stageChange: (request: () => Promise<ApiResult<StageResponse>>) => Promise<ApiResult<StageResponse> | null>;
  /** Reads the import again (status, answers, counts). */
  reload: () => void;
  /** Opens another step; asks first when the Item types step has unsaved choices. */
  goTo: (step: Step) => void;
  /** The Item types step tells the page how many unsaved choices it holds (null when it is not shown). */
  setUnsaved: (count: (() => number) | null) => void;
};

const LEAVE_TEXTS = {
  title: "Leave without saving?",
  body: (count: number) =>
    `You have ${count.toLocaleString("en-IN")} unsaved ${count === 1 ? "change" : "changes"} on the Item types step. They are lost if you leave now.`,
  stay: "Stay on this step",
  leave: "Leave without saving",
} as const;

const summaryOf = (reply: StageResponse): StageSummary => ({
  layout: reply.layout,
  openQuestions: reply.openQuestions,
  notices: reply.notices,
  counts: reply.counts,
  blockers: reply.blockers,
  newItemTypes: reply.newItemTypes,
  excludedRows: reply.excludedRows,
});

export default function ImportFlow({ importId }: { importId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [gate] = useState(() => new MutationGate());
  const subscribe = useCallback((notify: () => void) => gate.subscribe(notify), [gate]);
  const busy = useSyncExternalStore(subscribe, () => gate.busy, () => false);

  const [tick, setTick] = useState(0);
  const [read, setRead] = useState<ImportRead | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [loadedTick, setLoadedTick] = useState(-1);
  const [discardOpen, setDiscardOpen] = useState(false);
  // The owner was in the Preview when a change opened something on the Item types step: stay there (A11).
  const [stayInPreview, setStayInPreview] = useState(false);
  const stepRef = useRef<Step | null>(null);
  const unsavedRef = useRef<(() => number) | null>(null);
  const [leaving, setLeaving] = useState<{ count: number; go: () => void } | null>(null);
  const setUnsaved = useCallback((count: (() => number) | null) => {
    unsavedRef.current = count;
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.read(importId);
      if (!live) return;
      if (result.ok) {
        setRead(result.data);
        setFailure(null);
      } else setFailure(result);
      setLoadedTick(tick);
    })();
    return () => {
      live = false;
    };
  }, [importId, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);

  const stageChange = useCallback<FlowContext["stageChange"]>(
    async (request) => {
      const result = await gate.run(request);
      if (result === "busy") return null;
      if (result.ok) {
        const reply = result.data;
        if (stepRef.current === "preview") setStayInPreview(true);
        setRead((previous) => (previous ? { ...previous, status: reply.status, revision: reply.revision, stage: summaryOf(reply) } : previous));
        // Answers and counts stored with the change: read them back (no re-stage on the server).
        setTick((n) => n + 1);
        return result;
      }
      if (result.code === "CONFLICT") {
        if (gate.conflictSource() === "OTHER") showToast(messageFor(result));
        setTick((n) => n + 1);
      } else if (result.code === "NOT_IN_REVIEW" || result.code === "NOT_OPEN") {
        setTick((n) => n + 1);
      }
      return result;
    },
    [gate],
  );

  const requested = searchParams.get("step");
  const step = read ? resolveStep(read.status, read.stage, requested, stayInPreview) : null;
  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  /** Runs `go` now, or after the owner agrees to drop the Item types step's unsaved choices. */
  const guarded = useCallback((go: () => void) => {
    const count = unsavedRef.current?.() ?? 0;
    if (count > 0) setLeaving({ count, go });
    else go();
  }, []);

  const goTo = useCallback(
    (next: Step) => {
      guarded(() => {
        setStayInPreview(false);
        const params = new URLSearchParams(searchParams.toString());
        params.set("step", next);
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
        window.scrollTo({ top: 0 });
      });
    },
    [guarded, pathname, router, searchParams],
  );

  // Coming back to a tab in the middle of a commit: read the import again.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  if (!read) {
    if (failure && loadedTick >= 0) {
      return (
        <PageShell>
          <HeaderBand title="Import" backHref="/import" backLabel="Back to imports" />
          <ErrorNote
            action={
              <button type="button" className="min-h-11 font-semibold underline" onClick={reload}>
                Try again
              </button>
            }
          >
            {messageFor(failure)}
          </ErrorNote>
        </PageShell>
      );
    }
    return (
      <PageShell>
        <Skeleton className="h-24 w-full rounded-[24px]" />
        <Skeleton className="h-64 w-full rounded-[24px]" />
      </PageShell>
    );
  }

  const status = IMPORT_STATUS_LABELS[read.status];
  const ctx: FlowContext = { importId, read, gate, busy, stageChange, reload, goTo, setUnsaved };
  const steps = allowedSteps(read.status, read.stage);
  const previewLocked = steps.includes("preview") && !canOpen("preview", read.status, read.stage, stayInPreview);
  const badge = (entry: Step): string => {
    if (entry === "questions") {
      const open = plainQuestions(read.stage).length;
      return open > 0 ? ` (${open})` : "";
    }
    if (entry === "itemTypes" && itemTypesOpen(read.stage)) {
      const decisions = read.stage?.openQuestions.find((q) => q.kind === "ITEM_SETUP")?.decisions ?? 0;
      return ` (${decisions.toLocaleString("en-IN")})`;
    }
    return "";
  };

  return (
    <PageShell>
      <HeaderBand
        title={read.fileName}
        subtitle={read.sheetName && read.sheetName !== "CSV" ? `Sheet: ${read.sheetName}` : undefined}
        backHref="/import"
        backLabel="Back to imports"
        onBack={(event) => {
          if ((unsavedRef.current?.() ?? 0) === 0) return;
          event.preventDefault();
          guarded(() => router.push("/import"));
        }}
        icon={<FileUp size={22} className="shrink-0 text-primary" aria-hidden />}
        aside={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
            {canDiscard(read.status) && (
              <button type="button" className={cn(btnSecondary, "px-4")} disabled={busy} onClick={() => setDiscardOpen(true)}>
                <Trash2 size={15} aria-hidden /> {DISCARD_TEXTS.button}
              </button>
            )}
          </div>
        }
      />
      {canDiscard(read.status) && (
        <DiscardFlow
          importId={importId}
          fileName={read.fileName}
          open={discardOpen}
          onOpenChange={setDiscardOpen}
          gate={gate}
          onDiscarded={() => router.replace("/import")}
          onMovedOn={reload}
        />
      )}

      {steps.length > 1 && step && (
        <div className="flex flex-col gap-1">
          <nav aria-label="Import steps" className="flex gap-2 overflow-x-auto pb-1">
            {steps.map((entry) => (
              <button
                key={entry}
                type="button"
                aria-current={entry === step ? "step" : undefined}
                onClick={() => goTo(entry)}
                disabled={busy || (entry === "preview" && previewLocked)}
                aria-describedby={entry === "preview" && previewLocked ? "preview-locked" : undefined}
                className={cn(
                  "min-h-11 shrink-0 rounded-full border px-4 text-[13px] font-bold transition-colors disabled:opacity-50",
                  entry === step ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-accent",
                )}
              >
                {STEP_LABELS[entry]}
                {badge(entry)}
              </button>
            ))}
          </nav>
          {previewLocked && (
            <p id="preview-locked" className="text-[12px] text-muted-foreground-subtle">
              {PREVIEW_LOCKED_TEXT}
            </p>
          )}
        </div>
      )}

      <Updating busy={busy} />
      {failure && (
        <ErrorNote
          action={
            <button type="button" className="min-h-11 font-semibold underline" onClick={reload}>
              Try again
            </button>
          }
        >
          {messageFor(failure)}
        </ErrorNote>
      )}

      {step === "mapping" && <MappingReview ctx={ctx} />}
      {step === "questions" && <QuestionsStep ctx={ctx} />}
      {step === "itemTypes" && <ItemTypesStep ctx={ctx} />}
      {step === "preview" && <PreviewStep ctx={ctx} />}
      {step === "commit" && <CommitPanel ctx={ctx} />}
      {step === "summary" && <SummaryStep ctx={ctx} />}
      {step === null && <ErrorNote>This import was discarded.</ErrorNote>}

      <Sheet
        open={leaving !== null}
        onOpenChange={(open) => {
          if (!open) setLeaving(null);
        }}
        title={LEAVE_TEXTS.title}
        footer={
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} onClick={() => setLeaving(null)}>
              {LEAVE_TEXTS.stay}
            </button>
            <button
              type="button"
              className={cn(btnPrimary, "flex-1")}
              onClick={() => {
                const go = leaving?.go;
                unsavedRef.current = null;
                setLeaving(null);
                go?.();
              }}
            >
              {LEAVE_TEXTS.leave}
            </button>
          </div>
        }
      >
        <p className="text-[14px] text-foreground">{LEAVE_TEXTS.body(leaving?.count ?? 0)}</p>
      </Sheet>
    </PageShell>
  );
}
