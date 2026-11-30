"use client";

// The shop's imports, newest first: continue an unfinished one, see a
// finished one's summary, undo where the server says undo is allowed, discard
// one that has not been imported.

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Trash2, Undo2 } from "lucide-react";
import { Card, btnSecondary } from "@/components/ui/DetailParts";
import { DataTable, StatusBadge, type DataTableColumn } from "@/components/ui/DataTable";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { importApi, type ApiFailure } from "@/lib/import/ui/api";
import { formatTimestamp } from "@/lib/import/ui/dates";
import { DISCARD_TEXTS, canDiscard } from "@/lib/import/ui/discard";
import { messageFor } from "@/lib/import/ui/messages";
import { clampPage, pageCount } from "@/lib/import/ui/rowState";
import { IMPORT_STATUS_LABELS, listAction } from "@/lib/import/ui/statusLabels";
import type { ImportList as ImportListData, ListEntry } from "@/lib/import/ui/types";
import DiscardFlow from "./DiscardFlow";
import UndoFlow from "./UndoFlow";
import { ErrorNote } from "./parts";

const PAGE_SIZE = 20;

function countsText(entry: ListEntry): string {
  if (!entry.counts) return "Columns not chosen yet";
  const parts = [`${entry.counts.customers.toLocaleString("en-IN")} customers`];
  if (entry.counts.pledges > 0) parts.push(`${entry.counts.pledges.toLocaleString("en-IN")} pledges`);
  return parts.join(" · ");
}

export default function ImportList({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ImportListData | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<ListEntry | null>(null);
  const [discarding, setDiscarding] = useState<ListEntry | null>(null);
  const key = `${page}#${version}`;

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.list(page, PAGE_SIZE);
      if (!live) return;
      if (result.ok) {
        setData(result.data);
        setFailure(null);
        // A discard can empty the last page: step back to the last page that has imports.
        const clamped = clampPage(page, result.data.total, PAGE_SIZE);
        if (clamped !== page) setPage(clamped);
      } else setFailure(result);
      setLoadedKey(`${page}#${version}`);
    })();
    return () => {
      live = false;
    };
  }, [page, version]);

  const loading = loadedKey !== key;

  const columns: DataTableColumn<ListEntry>[] = [
    { key: "file", header: "File", role: "identity", cell: (entry) => <span className="break-all">{entry.fileName}</span> },
    {
      key: "status",
      header: "Status",
      role: "trailing",
      cell: (entry) => <StatusBadge tone={IMPORT_STATUS_LABELS[entry.status].tone}>{IMPORT_STATUS_LABELS[entry.status].label}</StatusBadge>,
    },
    { key: "uploaded", header: "Uploaded", cell: (entry) => formatTimestamp(entry.createdAt) },
    { key: "contents", header: "Contents", cell: countsText },
  ];

  const pages = data ? pageCount(data.total, PAGE_SIZE) : 1;

  return (
    <Card title="Your imports">
      <div className="flex flex-col gap-3 px-5 pb-5 lg:px-6 lg:pb-6">
        {failure && (
          <ErrorNote
            action={
              <button type="button" className="min-h-11 font-semibold underline" onClick={onChanged}>
                Try again
              </button>
            }
          >
            {messageFor(failure)}
          </ErrorNote>
        )}

        {loading && !data ? (
          <Skeleton className="h-32 w-full rounded-2xl" />
        ) : data ? (
          <DataTable
            rows={data.imports}
            columns={columns}
            tableOrder={["file", "uploaded", "contents", "status"]}
            rowId={(entry) => entry.id}
            label="Your imports"
            rowLabel={(entry) => `${entry.fileName}, ${IMPORT_STATUS_LABELS[entry.status].label}`}
            rowHref={(entry) => `/import/${entry.id}`}
            actionsHeader="Next step"
            actions={(entry) => (
              <>
                {listAction(entry.status) && (
                  <Link href={`/import/${entry.id}`} className={cn(btnSecondary, "px-4")}>
                    {listAction(entry.status)?.label}
                  </Link>
                )}
                {entry.undoable && (
                  <button type="button" className={cn(btnSecondary, "px-4")} onClick={() => setUndoing(entry)}>
                    <Undo2 size={15} aria-hidden /> Undo
                  </button>
                )}
                {canDiscard(entry.status) && (
                  <button type="button" className={cn(btnSecondary, "px-4")} onClick={() => setDiscarding(entry)}>
                    <Trash2 size={15} aria-hidden /> {DISCARD_TEXTS.button}
                  </button>
                )}
              </>
            )}
            empty={<p className="rounded-2xl bg-card-alt p-4 text-[14px] text-muted-foreground">No imports yet. Upload a file above to start.</p>}
          />
        ) : null}

        {data && pages > 1 && (
          <nav aria-label="Pages of imports" className="flex items-center justify-end gap-2">
            <button
              type="button"
              aria-label="Previous page"
              className="inline-flex size-11 items-center justify-center rounded-full border border-border bg-card hover:bg-accent disabled:opacity-40"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft size={18} aria-hidden />
            </button>
            <span className="text-[13px] font-semibold tabular-nums">
              Page {page} of {pages}
            </span>
            <button
              type="button"
              aria-label="Next page"
              className="inline-flex size-11 items-center justify-center rounded-full border border-border bg-card hover:bg-accent disabled:opacity-40"
              disabled={page >= pages || loading}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
            >
              <ChevronRight size={18} aria-hidden />
            </button>
          </nav>
        )}
      </div>

      {undoing && (
        <UndoFlow
          importId={undoing.id}
          fileName={undoing.fileName}
          open
          onOpenChange={(open) => {
            if (!open) setUndoing(null);
          }}
          onUndone={onChanged}
        />
      )}

      {discarding && (
        <DiscardFlow
          importId={discarding.id}
          fileName={discarding.fileName}
          open
          onOpenChange={(open) => {
            if (!open) setDiscarding(null);
          }}
          onDiscarded={onChanged}
          onMovedOn={onChanged}
        />
      )}
    </Card>
  );
}
