"use client";

// Discard an import that has not been imported, with a confirmation step.
// Shared by the imports list and the flow screen. The server decides: when it
// refuses (the import started importing meanwhile, or is already gone), its
// reason is shown and the screen re-reads the import when the sheet closes.

import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import { showToast } from "@/components/ui/Toast";
import { btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi, type ApiResult } from "@/lib/import/ui/api";
import { browserStorage, clearStoredDrafts } from "@/lib/import/ui/draftStore";
import { DISCARD_TEXTS, discardOutcome } from "@/lib/import/ui/discard";
import type { MutationGate } from "@/lib/import/ui/mutationGate";
import { ErrorNote } from "./parts";

export default function DiscardFlow({
  importId,
  fileName,
  open,
  onOpenChange,
  onDiscarded,
  onMovedOn,
  gate,
}: {
  importId: string;
  fileName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the import is discarded (the sheet is already closing). */
  onDiscarded: () => void;
  /** Called when the sheet closes after a refusal that means the import changed. */
  onMovedOn: () => void;
  /** The import page's gate, so a discard never overlaps another change of the same import. */
  gate?: MutationGate;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [movedOn, setMovedOn] = useState(false);

  async function confirm() {
    if (running) return;
    setRunning(true);
    const request = () => importApi.discard(importId);
    const result: ApiResult<unknown> | "busy" = gate ? await gate.run(request) : await request();
    setRunning(false);
    if (result === "busy") return;
    const outcome = discardOutcome(result);
    if (outcome.kind === "done") {
      // The Item types step's stored choices go with the import's staged data (O1).
      clearStoredDrafts(browserStorage(), importId);
      setError(null);
      onOpenChange(false);
      showToast(DISCARD_TEXTS.done);
      onDiscarded();
      return;
    }
    setError(outcome.message);
    if (outcome.refresh) setMovedOn(true);
  }

  function close(next: boolean) {
    if (running) return;
    onOpenChange(next);
    if (!next) {
      setError(null);
      if (movedOn) {
        setMovedOn(false);
        onMovedOn();
      }
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={DISCARD_TEXTS.title}
      description={fileName}
      dismissible={!running}
      footer={
        movedOn ? (
          <button type="button" className={cn(btnPrimary, "w-full")} onClick={() => close(false)}>
            Close
          </button>
        ) : (
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} onClick={() => close(false)} disabled={running}>
              {DISCARD_TEXTS.keep}
            </button>
            <button type="button" className={cn(btnPrimary, "flex-1")} onClick={confirm} disabled={running}>
              {running ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Trash2 size={15} aria-hidden />}
              {running ? DISCARD_TEXTS.running : DISCARD_TEXTS.confirm}
            </button>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-3 text-[14px] text-foreground">
        {!movedOn && <p>{DISCARD_TEXTS.body}</p>}
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </Sheet>
  );
}
