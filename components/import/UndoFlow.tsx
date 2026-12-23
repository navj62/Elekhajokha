"use client";

// Undo an import, with a confirmation step. Shared by the imports list, the
// summary and the stopped-import panel. The server decides everything (which
// import may be undone, and whether the owner has worked on what it created
// since); when it refuses, every reason it gives is listed.

import { useState } from "react";
import { Loader2, Undo2 } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import { btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { cn } from "@/lib/utils";
import { importApi, type ApiResult } from "@/lib/import/ui/api";
import { browserStorage, clearStoredDrafts } from "@/lib/import/ui/draftStore";
import { messageFor } from "@/lib/import/ui/messages";
import type { MutationGate } from "@/lib/import/ui/mutationGate";
import type { CommitCounts, UndoReason, UndoReply } from "@/lib/import/ui/types";
import { ErrorNote } from "./parts";

type Outcome =
  | { kind: "done"; removed: UndoReply["removed"] }
  | { kind: "blocked"; message: string; reasons: UndoReason[] }
  | { kind: "error"; message: string };

function reasonsOf(body: Record<string, unknown>): UndoReason[] {
  const list = body.reasons;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (entry): entry is UndoReason => typeof entry === "object" && entry !== null && typeof (entry as UndoReason).message === "string",
  );
}

export default function UndoFlow({
  importId,
  fileName,
  counts,
  open,
  onOpenChange,
  onUndone,
  gate,
}: {
  importId: string;
  fileName: string;
  counts?: CommitCounts | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called when the sheet closes after a successful undo. */
  onUndone: () => void;
  /** The import page's gate, so undo never overlaps another change of the same import. */
  gate?: MutationGate;
}) {
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function confirm() {
    if (running) return;
    setRunning(true);
    const request = () => importApi.undo(importId);
    const result: ApiResult<UndoReply> | "busy" = gate ? await gate.run(request) : await request();
    setRunning(false);
    if (result === "busy") return;
    if (result.ok) {
      // Nothing of this import is in review any more: its stored Item types choices go too (O1).
      clearStoredDrafts(browserStorage(), importId);
      // The owner reads what was removed first; the page refreshes when the sheet closes.
      setOutcome({ kind: "done", removed: result.data.removed });
      return;
    }
    if (result.code === "UNDO_BLOCKED") {
      setOutcome({ kind: "blocked", message: messageFor(result), reasons: reasonsOf(result.body) });
      return;
    }
    setOutcome({ kind: "error", message: messageFor(result) });
  }

  function close(next: boolean) {
    if (running) return;
    const wasDone = outcome?.kind === "done";
    onOpenChange(next);
    if (!next) {
      setOutcome(null);
      if (wasDone) onUndone();
    }
  }

  const done = outcome?.kind === "done";

  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={done ? "Import undone" : "Undo this import?"}
      description={fileName}
      dismissible={!running}
      footer={
        done || outcome?.kind === "blocked" ? (
          <button type="button" className={cn(btnPrimary, "w-full")} onClick={() => close(false)}>
            Close
          </button>
        ) : (
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} onClick={() => close(false)} disabled={running}>
              Keep the import
            </button>
            <button type="button" className={cn(btnPrimary, "flex-1")} onClick={confirm} disabled={running}>
              {running ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Undo2 size={15} aria-hidden />}
              {running ? "Undoing…" : "Undo import"}
            </button>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-3 text-[14px] text-foreground">
        {outcome?.kind === "done" ? (
          <>
            <p>Everything this import created was removed.</p>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">
              <li>{outcome.removed.customers.toLocaleString("en-IN")} customers removed</li>
              <li>{outcome.removed.pledges.toLocaleString("en-IN")} pledges removed, with their items</li>
              <li>{outcome.removed.itemTypes.toLocaleString("en-IN")} item types removed</li>
              {outcome.removed.itemTypesKept > 0 && (
                <li>{outcome.removed.itemTypesKept.toLocaleString("en-IN")} item types kept, because other pledges or items use them</li>
              )}
            </ul>
          </>
        ) : outcome?.kind === "blocked" ? (
          <>
            <ErrorNote>{outcome.message}</ErrorNote>
            {outcome.reasons.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-[13px] text-foreground">
                {outcome.reasons.map((reason) => (
                  <li key={reason.code}>{reason.message}</li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p>Undo removes everything this import created:</p>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground">
              <li>
                the customers it created
                {counts ? ` (${counts.customersCreated.toLocaleString("en-IN")})` : ""}
              </li>
              <li>
                the pledges it created, with their items
                {counts ? ` (${counts.pledges.toLocaleString("en-IN")} pledges, ${counts.items.toLocaleString("en-IN")} items)` : ""}
              </li>
              <li>the item types it created, if nothing else uses them</li>
            </ul>
            <p className="text-[13px] text-muted-foreground">
              Customers you already had, and that this import only linked to, are not changed. If you have worked on any
              of these pledges or customers since, the undo is refused and you will see why.
            </p>
            {outcome?.kind === "error" && <ErrorNote>{outcome.message}</ErrorNote>}
          </>
        )}
      </div>
    </Sheet>
  );
}
