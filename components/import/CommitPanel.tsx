"use client";

// The import running: calls the chunk route until it is done, with a progress
// bar. A lost reply is retried (3 times, 1 s / 2 s / 4 s); then "Continue
// import". Leaving the page while it runs asks first. A stopped import shows
// the server's stored message, with Resume, and Undo when the server allows it.

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Play, RotateCcw, Undo2 } from "lucide-react";
import { showToast } from "@/components/ui/Toast";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi, type ApiResult } from "@/lib/import/ui/api";
import { progressPercent, runCommitLoop } from "@/lib/import/ui/commitLoop";
import { messageFor } from "@/lib/import/ui/messages";
import type { ChunkReply, CommitProgress } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import UndoFlow from "./UndoFlow";
import { hasAutoRun, takeAutoRun } from "./commitAutoRun";
import { ErrorNote, InfoNote, ProgressBar } from "./parts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export default function CommitPanel({ ctx }: { ctx: FlowContext }) {
  const { importId, read, gate, reload } = ctx;
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CommitProgress | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Leaving or reloading the page while chunks are being written asks first.
  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const runLoop = useCallback(async () => {
    setRunning(true);
    setMessage(null);
    const outcome = await runCommitLoop({
      chunk: async (): Promise<ApiResult<ChunkReply>> => {
        for (;;) {
          const result = await gate.run(() => importApi.chunk(importId));
          if (result !== "busy") return result;
          await sleep(300);
        }
      },
      sleep,
      onProgress: (next) => {
        if (live.current) setProgress(next);
      },
      shouldStop: () => !live.current,
    });
    if (!live.current) return;
    setRunning(false);
    switch (outcome.kind) {
      case "done":
        showToast("Import finished.");
        reload();
        break;
      case "failed":
      case "stateChanged":
        // The stored message and the new status come with the next read.
        reload();
        break;
      case "interrupted":
        setMessage(messageFor(outcome.failure));
        break;
      case "stopped":
        break;
    }
  }, [gate, importId, reload]);

  // Started from the preview a moment ago: run at once. Found committing any other way: offer to continue.
  // The mark is taken inside the timer, so a dev-mode double mount (effect, cleanup, effect) still runs once.
  useEffect(() => {
    if (read.status !== "COMMITTING" || !hasAutoRun(importId)) return;
    const timer = setTimeout(() => {
      if (takeAutoRun(importId)) void runLoop();
    }, 0);
    return () => clearTimeout(timer);
  }, [read.status, importId, runLoop]);

  async function resume() {
    setMessage(null);
    const result = await gate.run(() => importApi.resume(importId));
    if (result === "busy") return;
    if (!result.ok) {
      setMessage(messageFor(result));
      if (result.code === "NOT_FAILED") reload();
      return;
    }
    reload();
    await runLoop();
  }

  const percent = progressPercent(progress);

  if (read.status === "FAILED") {
    return (
      <Card title="The import stopped">
        <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
          <ErrorNote>{read.error ?? "The import stopped. Nothing was lost. Resume to continue."}</ErrorNote>
          <p className="text-[13px] text-muted-foreground">
            What was imported so far is kept. Resume to continue from where it stopped, or undo to remove what this import created.
          </p>
          {message && <ErrorNote>{message}</ErrorNote>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} disabled={ctx.busy || running} onClick={resume}>
              {running ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <RotateCcw size={15} aria-hidden />} Resume
            </button>
            {read.undoable && (
              <button type="button" className={btnSecondary} disabled={ctx.busy || running} onClick={() => setUndoOpen(true)}>
                <Undo2 size={15} aria-hidden /> Undo
              </button>
            )}
          </div>
        </div>
        <UndoFlow
          importId={importId}
          fileName={read.fileName}
          counts={read.commitCounts}
          open={undoOpen}
          onOpenChange={setUndoOpen}
          onUndone={reload}
          gate={gate}
        />
      </Card>
    );
  }

  return (
    <Card title={running ? "Importing…" : "Import"}>
      <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
        {progress ? (
          <>
            <ProgressBar percent={percent} label="Imported so far" />
            <p className="text-[13px] text-muted-foreground tabular-nums">
              {progress.pledges.done.toLocaleString("en-IN")} of {progress.pledges.total.toLocaleString("en-IN")} pledges ·{" "}
              {progress.customers.done.toLocaleString("en-IN")} of {progress.customers.total.toLocaleString("en-IN")} customers
            </p>
          </>
        ) : running ? (
          <p role="status" className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
            <Loader2 size={16} className="animate-spin text-primary" aria-hidden /> Starting…
          </p>
        ) : null}

        {running && <InfoNote>Keep this page open until the import finishes. Each part is saved as it goes, so nothing is lost if it stops.</InfoNote>}

        {!running && (
          <>
            {message ? (
              <ErrorNote>{message}</ErrorNote>
            ) : (
              <InfoNote>This import is not finished. Continue it to write the rest.</InfoNote>
            )}
            <button type="button" className={cn(btnPrimary, "self-start")} disabled={ctx.busy} onClick={() => void runLoop()}>
              <Play size={15} aria-hidden /> Continue import
            </button>
          </>
        )}
      </div>
    </Card>
  );
}
