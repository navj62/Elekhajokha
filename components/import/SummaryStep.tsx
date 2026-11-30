"use client";

// What the import wrote, and Undo (only where the server allows it: the
// shop's latest import, nothing else unfinished; the owner-action checks run
// when Undo is pressed and are listed if it is refused).

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Undo2 } from "lucide-react";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { formatTimestamp } from "@/lib/import/ui/dates";
import type { FlowContext } from "./ImportFlow";
import UndoFlow from "./UndoFlow";
import { Count, InfoNote } from "./parts";

export default function SummaryStep({ ctx }: { ctx: FlowContext }) {
  const { read } = ctx;
  const [undoOpen, setUndoOpen] = useState(false);
  const counts = read.commitCounts;

  if (read.status === "UNDONE") {
    return (
      <Card title="This import was undone">
        <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
          <p className="text-[14px] text-foreground">Everything it created was removed. The record stays here as history.</p>
          <Link href="/import" className={`${btnSecondary} self-start`}>
            Back to imports
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <CheckCircle2 size={18} className="text-status-active" aria-hidden /> Import finished
        </span>
      }
    >
      <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
        {read.committedAt && <p className="text-[13px] text-muted-foreground">Finished {formatTimestamp(read.committedAt)}</p>}
        {counts && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Count label="Customers created" value={counts.customersCreated} />
            <Count label="Linked to your customers" value={counts.customersLinked} />
            <Count label="Pledges" value={counts.pledges} />
            <Count label="Items" value={counts.items} />
            <Count label="Item types created" value={counts.itemTypesCreated} />
            <Count label="Rows left out" value={counts.rowsExcluded} />
          </div>
        )}
        <InfoNote>Imported pledges wrote nothing to the cash book: those loans were paid out before.</InfoNote>
        <div className="flex flex-wrap gap-2">
          <Link href="/customers" className={btnPrimary}>
            See customers
          </Link>
          {read.undoable && (
            <button type="button" className={btnSecondary} disabled={ctx.busy} onClick={() => setUndoOpen(true)}>
              <Undo2 size={15} aria-hidden /> Undo this import
            </button>
          )}
        </div>
        {!read.undoable && (
          <p className="text-[12px] text-muted-foreground-subtle">Undo is offered only for your latest import, while no other import is unfinished.</p>
        )}
      </div>
      <UndoFlow
        importId={read.id}
        fileName={read.fileName}
        counts={counts}
        open={undoOpen}
        onOpenChange={setUndoOpen}
        onUndone={ctx.reload}
        gate={ctx.gate}
      />
    </Card>
  );
}
