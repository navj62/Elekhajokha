"use client";

// The editable preview: customers, pledges (with their items), items to place,
// and excluded rows; all or only rows with problems; paged. Counts and what
// blocks the import come from the server's latest staging run
// (getImportBlockers). A row opens in a sheet to edit, answer, exclude or
// place it; every change re-stages on the server and the page is read again.

import { useEffect, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, Upload } from "lucide-react";
import Sheet from "@/components/ui/Sheet";
import StickyActions from "@/components/ui/StickyActions";
import { showToast } from "@/components/ui/Toast";
import { DataTable, StatusBadge, type DataTableColumn } from "@/components/ui/DataTable";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { importApi, type ApiFailure } from "@/lib/import/ui/api";
import { browserStorage, clearStoredDrafts } from "@/lib/import/ui/draftStore";
import { LOCAL_MESSAGES, messageFor } from "@/lib/import/ui/messages";
import { cellText, clampPage, pageCount, reresolve, rowFlags, rowTitle, valueText } from "@/lib/import/ui/rowState";
import { itemTypesOpen, plainQuestions } from "@/lib/import/ui/steps";
import type { ExcludedRow, ReadKind, RowsPage, StagedRow } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import RowSheet from "./RowSheet";
import { markAutoRun } from "./commitAutoRun";
import { Count, ErrorNote, InfoNote } from "./parts";

const PAGE_SIZE = 50;
/** On "With problems", a row that leaves the list after a change most likely has no problem left. */
const ROW_FIXED = "This row has no problems left, so it left the “With problems” list.";

type Tab = ReadKind;
const TAB_LABELS: Record<Tab, string> = {
  CUSTOMER: "Customers",
  PLEDGE: "Pledges",
  UNPLACED_ITEM: "Items to place",
  EXCLUDED: "Excluded",
};

function RowBadges({ row }: { row: StagedRow }) {
  const flags = rowFlags(row);
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {flags.checks > 0 && (
        <StatusBadge tone="at-risk">
          <AlertTriangle size={11} aria-hidden /> Needs your check
        </StatusBadge>
      )}
      {flags.errors > 0 && (
        <StatusBadge tone="critical">
          {flags.errors} {flags.errors === 1 ? "problem" : "problems"}
        </StatusBadge>
      )}
      {flags.questions > 0 && (
        <StatusBadge tone="watch">
          {flags.questions} {flags.questions === 1 ? "question" : "questions"}
        </StatusBadge>
      )}
      {row.data.link && <StatusBadge tone="released">Linked</StatusBadge>}
      {flags.checks + flags.errors + flags.questions === 0 && !row.data.link && <StatusBadge tone="active">Ready</StatusBadge>}
    </div>
  );
}

const value = (row: StagedRow, key: string) => valueText(row.data.values[key]) || cellText(row.raw[key]);

export default function PreviewStep({ ctx }: { ctx: FlowContext }) {
  const { importId, read } = ctx;
  const stage = read.stage;
  const [tab, setTab] = useState<Tab>("CUSTOMER");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [rowsPage, setRowsPage] = useState<RowsPage | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [openRef, setOpenRef] = useState<string | null>(null);
  const [confirmImport, setConfirmImport] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const filter = tab === "EXCLUDED" || !problemsOnly ? "all" : "problems";
  const key = `${tab}|${filter}|${page}|${read.revision}|${refresh}`;

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.read(importId, { kind: tab, filter, page, pageSize: PAGE_SIZE });
      if (!live) return;
      if (!result.ok) {
        setFailure(result);
      } else if (result.data.rows) {
        const rows = result.data.rows;
        // A change can empty the page: go back to the last page that has rows.
        const clamped = clampPage(page, rows.total, PAGE_SIZE);
        if (clamped !== page) {
          setPage(clamped);
          return;
        }
        setRowsPage(rows);
        setFailure(null);
      }
      setLoadedKey(`${tab}|${filter}|${page}|${read.revision}|${refresh}`);
    })();
    return () => {
      live = false;
    };
  }, [importId, tab, filter, page, read.revision, refresh]);

  const loading = loadedKey !== key;
  const stagedRows = rowsPage && rowsPage.kind !== "EXCLUDED" && rowsPage.kind === tab ? rowsPage.rows : [];
  const excludedRows = rowsPage && rowsPage.kind === "EXCLUDED" && tab === "EXCLUDED" ? rowsPage.rows : [];
  const openRow = openRef ? reresolve(openRef, stagedRows) : null;

  // The open row disappeared after a change (excluded, merged, moved to another page): close with a word.
  useEffect(() => {
    if (openRef && !loading && rowsPage && openRow === null) {
      const timer = setTimeout(() => {
        setOpenRef(null);
        showToast(filter === "problems" ? ROW_FIXED : (LOCAL_MESSAGES.ROW_GONE ?? ""));
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [openRef, openRow, loading, rowsPage, filter]);

  if (!stage) return null;
  const { counts, blockers } = stage;

  const switchTab = (next: Tab) => {
    setTab(next);
    setPage(1);
    setOpenRef(null);
  };

  async function include(row: ExcludedRow) {
    const result = await ctx.stageChange(() => importApi.excludeRow(importId, { action: "include", rowNumbers: [row.rowNumber] }));
    if (result && !result.ok && result.code !== "CONFLICT") showToast(messageFor(result));
  }

  async function startImport() {
    setImportError(null);
    const result = await ctx.gate.run(() => importApi.startCommit(importId));
    if (result === "busy") return;
    setConfirmImport(false);
    if (result.ok) {
      // The import is committing: the Item types step's stored choices are done with (O1).
      clearStoredDrafts(browserStorage(), importId);
      markAutoRun(importId);
      ctx.reload();
      return;
    }
    if (result.code === "BLOCKED" || result.code === "CONFLICT") ctx.reload();
    setImportError(messageFor(result));
  }

  const tabs: Tab[] = ["CUSTOMER", ...(counts.pledges > 0 || stage.layout !== "CUSTOMERS_ONLY" ? (["PLEDGE"] as Tab[]) : []), ...(counts.unplacedItems > 0 ? (["UNPLACED_ITEM"] as Tab[]) : []), "EXCLUDED"];
  const tabCount: Record<Tab, number> = {
    CUSTOMER: counts.customers,
    PLEDGE: counts.pledges,
    UNPLACED_ITEM: counts.unplacedItems,
    EXCLUDED: stage.excludedRows,
  };

  const columns: DataTableColumn<StagedRow>[] =
    tab === "CUSTOMER"
      ? [
          { key: "name", header: "Customer", role: "identity", cell: (row) => <span className="break-words">{rowTitle(row)}</span> },
          { key: "state", header: "State", role: "trailing", cell: (row) => <RowBadges row={row} /> },
          { key: "region", header: "Town", cell: (row) => value(row, "region") || "—" },
          { key: "mobile", header: "Mobile", cell: (row) => value(row, "mobile") || "—" },
          { key: "rows", header: "File rows", cell: (row) => row.data.rowNumbers.join(", ") },
        ]
      : tab === "PLEDGE"
        ? [
            { key: "pledge", header: "Pledge", role: "identity", cell: (row) => rowTitle(row) },
            { key: "state", header: "State", role: "trailing", cell: (row) => <RowBadges row={row} /> },
            { key: "date", header: "Date", cell: (row) => value(row, "pledgeDate") || "—" },
            {
              key: "amount",
              header: "Loan (₹)",
              cell: (row) => {
                const text = value(row, "loanAmount");
                return text ? `₹${text}` : "—";
              },
            },
            { key: "items", header: "Items", cell: (row) => (row.items ?? []).map((item) => rowTitle(item)).join(", ") || "—" },
            { key: "rows", header: "File rows", cell: (row) => row.data.rowNumbers.join(", ") },
          ]
        : [
            { key: "item", header: "Item", role: "identity", cell: (row) => rowTitle(row) },
            { key: "state", header: "State", role: "trailing", cell: (row) => <RowBadges row={row} /> },
            { key: "number", header: "Pledge number", cell: (row) => row.pledgeRef ?? "—" },
            { key: "choices", header: "Can go into", cell: (row) => `${(row.data.candidates ?? []).length} pledges` },
            { key: "rows", header: "File row", cell: (row) => String(row.rowNumber) },
          ];

  const total = rowsPage?.total ?? 0;
  const pages = pageCount(total, PAGE_SIZE);

  return (
    <>
      <section className="flex flex-col gap-3 rounded-[24px] border border-border bg-card p-4 lg:p-6" aria-label="What is left to do">
        <div className="flex flex-wrap gap-2">
          <Count label="Problems" value={blockers.errors} tone="error" />
          <Count label="Needs your check" value={blockers.checks} tone="check" />
          <Count label="Open questions" value={blockers.openSteps} tone="check" />
          <Count label="Items to place" value={blockers.unplacedItems} tone="check" />
        </div>
        {blockers.blocked ? (
          <InfoNote tone="check">
            Fix, answer or exclude these before you import. Rows you exclude are left out of the import.
            {plainQuestions(stage).length > 0 && (
              <>
                {" "}
                <button type="button" className="min-h-11 font-semibold underline" onClick={() => ctx.goTo("questions")}>
                  Open the questions
                </button>
              </>
            )}
            {itemTypesOpen(stage) && (
              <>
                {" "}
                <button type="button" className="min-h-11 font-semibold underline" onClick={() => ctx.goTo("itemTypes")}>
                  Open the item types
                </button>
              </>
            )}
          </InfoNote>
        ) : (
          <InfoNote>Nothing is left to fix. Check the rows, then import.</InfoNote>
        )}
        <p className="text-[13px] text-muted-foreground">
          {counts.customers.toLocaleString("en-IN")} customers ({counts.customersLinked.toLocaleString("en-IN")} linked to customers you
          have) · {counts.pledges.toLocaleString("en-IN")} pledges · {counts.items.toLocaleString("en-IN")} items ·{" "}
          {stage.excludedRows.toLocaleString("en-IN")} rows excluded
        </p>
      </section>

      <div className="flex flex-col gap-3">
        <nav aria-label="What to show" className="flex gap-2 overflow-x-auto pb-1">
          {tabs.map((entry) => (
            <button
              key={entry}
              type="button"
              aria-current={entry === tab ? "page" : undefined}
              onClick={() => switchTab(entry)}
              className={cn(
                "min-h-11 shrink-0 rounded-full border px-4 text-[13px] font-bold transition-colors",
                entry === tab ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-accent",
              )}
            >
              {TAB_LABELS[entry]} ({tabCount[entry].toLocaleString("en-IN")})
            </button>
          ))}
        </nav>
        {tab !== "EXCLUDED" && (
          <div className="flex gap-2" role="group" aria-label="Filter rows">
            {[false, true].map((only) => (
              <button
                key={String(only)}
                type="button"
                aria-pressed={problemsOnly === only}
                onClick={() => {
                  setProblemsOnly(only);
                  setPage(1);
                }}
                className={cn(
                  "min-h-11 rounded-full border px-4 text-[13px] font-semibold transition-colors",
                  problemsOnly === only ? "border-primary bg-accent text-foreground" : "border-border bg-card text-muted-foreground hover:bg-accent",
                )}
              >
                {only ? "With problems" : "All"}
              </button>
            ))}
          </div>
        )}
      </div>

      {failure && (
        <ErrorNote
          action={
            <button type="button" className="min-h-11 font-semibold underline" onClick={() => setRefresh((n) => n + 1)}>
              Try again
            </button>
          }
        >
          {messageFor(failure)}
        </ErrorNote>
      )}

      {loading && !rowsPage ? (
        <Skeleton className="h-64 w-full rounded-2xl" />
      ) : tab === "EXCLUDED" ? (
        <Card>
          {excludedRows.length === 0 ? (
            <p className="p-5 text-[14px] text-muted-foreground lg:p-6">No rows are excluded.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {excludedRows.map((row) => (
                <li key={row.rowNumber} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between lg:px-6">
                  <div className="min-w-0">
                    <p className="text-[14px] font-bold text-foreground">
                      File row {row.rowNumber}
                      {row.scope === "ITEM" ? " · only its item" : ""}
                    </p>
                    <p className="text-[12px] break-words text-muted-foreground">
                      {Object.values(row.cells)
                        .slice(0, 4)
                        .map((cell) => cellText(cell))
                        .join(" · ")}
                    </p>
                  </div>
                  <button type="button" className={cn(btnSecondary, "px-4")} disabled={ctx.busy} onClick={() => include(row)}>
                    Include again
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : (
        <div className={cn(loading && "opacity-60 transition-opacity")}>
          <DataTable
            rows={stagedRows}
            columns={columns}
            rowId={(row) => row.data.rowRef}
            label={TAB_LABELS[tab]}
            rowLabel={(row) => rowTitle(row)}
            onRowClick={(row) => setOpenRef(row.data.rowRef)}
            empty={
              <p className="rounded-2xl bg-card-alt p-4 text-[14px] text-muted-foreground">
                {problemsOnly ? "No rows with problems here." : "Nothing here."}
              </p>
            }
          />
        </div>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-end gap-2">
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

      {importError && <ErrorNote>{importError}</ErrorNote>}

      <StickyActions
        stickyOnDesktop
        leading={
          <span className="text-[13px] font-semibold text-muted-foreground">
            {blockers.blocked ? "Fix the problems above first" : "Ready to import"}
          </span>
        }
      >
        <button
          type="button"
          className={btnPrimary}
          disabled={blockers.blocked || ctx.busy || counts.customers === 0}
          onClick={() => setConfirmImport(true)}
        >
          <Upload size={15} aria-hidden /> Import
        </button>
      </StickyActions>

      {openRow && (
        <RowSheet ctx={ctx} row={openRow} list={stage.itemTypeList ?? []} onClose={() => setOpenRef(null)} refreshing={loading} />
      )}

      <Sheet
        open={confirmImport}
        onOpenChange={(open) => {
          if (!ctx.busy) setConfirmImport(open);
        }}
        title="Import now?"
        dismissible={!ctx.busy}
        footer={
          <div className="flex w-full gap-2">
            <button type="button" className={cn(btnSecondary, "flex-1")} disabled={ctx.busy} onClick={() => setConfirmImport(false)}>
              Not yet
            </button>
            <button type="button" className={cn(btnPrimary, "flex-1")} disabled={ctx.busy} onClick={startImport}>
              {ctx.busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Upload size={15} aria-hidden />}
              {ctx.busy ? "Starting…" : "Import"}
            </button>
          </div>
        }
      >
        <div className="flex flex-col gap-2 text-[14px] text-foreground">
          <p>
            This adds {(counts.customers - counts.customersLinked).toLocaleString("en-IN")} new customers,{" "}
            {counts.pledges.toLocaleString("en-IN")} pledges and {counts.items.toLocaleString("en-IN")} items to your shop
            {counts.customersLinked > 0
              ? `. ${counts.customersLinked.toLocaleString("en-IN")} ${counts.customersLinked === 1 ? "customer in the file is" : "customers in the file are"} linked to customers you already have`
              : ""}
            .
          </p>
          <p className="text-[13px] text-muted-foreground">
            Imported pledges write nothing to the cash book. You can undo this import afterwards, as long as you have not worked on what it
            created.
          </p>
        </div>
      </Sheet>
    </>
  );
}
