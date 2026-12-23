"use client";

// The Item types step (owner decisions D1-D6, A1-A12, 2026-12-02): every
// distinct item text of the file is one line. For each, the owner picks one of
// the shop's types or names a new type (a name that is already a type joins
// it), then the metal where the file does not say, then the purity per type
// and metal. Settled here, before any row is fixed: the Preview opens once
// nothing is open. 50 lines per page with search and filters; the owner's
// choices are kept across pages and saved with one Save (one request), and
// kept in this tab's sessionStorage until then (owner decision O1). Only
// the documented suggestion is pre-selected, marked Suggested, and stored only
// for lines that were on screen.

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import StickyActions from "@/components/ui/StickyActions";
import { Card, btnPrimary, btnSecondary } from "@/components/ui/DetailParts";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/utils";
import { importApi, type ApiFailure } from "@/lib/import/ui/api";
import { ownValue } from "@/lib/import/ownKey";
import { purityKey } from "@/lib/import/ui/answerOptions";
import { DRAFT_TEXTS, browserStorage, draftsAreStored, restoreStoredDrafts, settleSave, writeStoredDrafts } from "@/lib/import/ui/draftStore";
import {
  type Drafts,
  EMPTY_DRAFTS,
  LINES_PER_PAGE,
  type LineChoice,
  type LineFilter,
  ITEM_TYPE_TEXTS,
  buildItemTypesPatch,
  choiceProblem,
  inFilter,
  isChanged,
  isUnfinished,
  lineNotes,
  matchesSearch,
  newTypeNames,
  shownChoice,
  typeOptions,
  unsavedCount,
} from "@/lib/import/ui/itemTypeDrafts";
import { messageFor } from "@/lib/import/ui/messages";
import { clampPage, pageCount } from "@/lib/import/ui/rowState";
import { itemTypesOpen } from "@/lib/import/ui/steps";
import type { ItemTypeEntry, ItemTypeLine } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import TypePicker from "./TypePicker";
import { ErrorNote, FieldLabel, InfoNote, OptionButton, inputClass } from "./parts";

const METAL_LABEL = { GOLD: "Gold", SILVER: "Silver" } as const;
const NO_PAIRS: readonly { itemType: string; metal: "GOLD" | "SILVER" }[] = [];

const FILTERS: { value: LineFilter; label: string }[] = [
  { value: "OPEN", label: "Needs a choice" },
  { value: "ALL", label: "All" },
  { value: "NEW", label: "New types" },
  { value: "AUTO", label: "Matched automatically" },
  { value: "UNSAVED", label: "Not saved" },
];

const n = (value: number) => value.toLocaleString("en-IN");
const plural = (value: number, one: string, many: string) => `${n(value)} ${value === 1 ? one : many}`;

type View = { filter: LineFilter; query: string; page: number };

/** The lines a view shows, and the page of them on screen. */
function pageOf(lines: readonly ItemTypeLine[], drafts: Drafts, list: readonly ItemTypeEntry[], view: View) {
  const visible = lines.filter((line) => inFilter(line, drafts, view.filter, list) && matchesSearch(line, drafts, view.query));
  const page = clampPage(view.page, visible.length, LINES_PER_PAGE);
  return { visible, page, shown: visible.slice((page - 1) * LINES_PER_PAGE, page * LINES_PER_PAGE) };
}

export default function ItemTypesStep({ ctx }: { ctx: FlowContext }) {
  const { importId, read } = ctx;
  const stage = read.stage;
  const [lines, setLines] = useState<ItemTypeLine[] | null>(null);
  const [list, setList] = useState<ItemTypeEntry[]>([]);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [drafts, setDrafts] = useState<Drafts>(EMPTY_DRAFTS);
  // Lines that were on a page the owner left: their suggestions count as seen (A12).
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [chosenFilter, setChosenFilter] = useState<LineFilter | null>(null);
  const [query, setQuery] = useState("");
  const [requestedPage, setRequestedPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState<ReadonlySet<string>>(new Set());
  // O1: the revision the lines on screen were read at; the stored choices are stamped with it.
  const [linesRevision, setLinesRevision] = useState<number | null>(null);
  // Restored once per visit, when the lines first arrive (a ref: StrictMode's second effect run must not redo it).
  const restored = useRef(false);
  const [storeReady, setStoreReady] = useState(false);
  const [draftNote, setDraftNote] = useState<keyof typeof DRAFT_TEXTS | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.read(importId, { itemTypes: true });
      if (!live) return;
      if (result.ok) {
        setLines(result.data.stage?.itemTypeLines ?? []);
        setList(result.data.stage?.itemTypeList ?? []);
        setLinesRevision(result.data.revision);
        setFailure(null);
        if (!restored.current) {
          restored.current = true;
          // Compared with the revision these lines were read at: another tab may have changed the import.
          const back = restoreStoredDrafts(browserStorage(), importId, result.data.revision);
          if (back.drafts !== null) setDrafts(back.drafts);
          setDraftNote(back.note);
          setStoreReady(true);
        }
      } else setFailure(result);
    })();
    return () => {
      live = false;
    };
  }, [importId, read.revision, refresh]);

  // Every change of the choices is kept in this tab's storage (only once the stored ones were read).
  useEffect(() => {
    if (!storeReady || linesRevision === null) return;
    writeStoredDrafts(browserStorage(), importId, linesRevision, drafts);
  }, [storeReady, importId, linesRevision, drafts]);

  const all = lines ?? [];
  const purityRows = stage?.openQuestions.find((question) => question.kind === "ITEM_SETUP")?.purityRows ?? NO_PAIRS;
  // Only what a Save would send counts: an unfinished choice never triggers the leave warning.
  const unsaved = unsavedCount(all, drafts, list, purityRows);

  // The page asks before leaving with unsaved choices (step buttons, back link), and so does the browser.
  const { setUnsaved } = ctx;
  useEffect(() => {
    setUnsaved(() => ({
      count: unsavedCount(lines ?? [], drafts, list, purityRows),
      kept: linesRevision !== null && draftsAreStored(browserStorage(), importId, linesRevision, drafts),
    }));
    return () => setUnsaved(null);
  }, [setUnsaved, lines, drafts, list, purityRows, importId, linesRevision]);
  const hasUnsaved = unsaved > 0;
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved]);

  const filter: LineFilter = chosenFilter ?? (all.some((line) => line.needsType || line.needsMetal) ? "OPEN" : "ALL");
  const view: View = { filter, query, page: requestedPage };
  const { visible, page, shown } = pageOf(all, drafts, list, view);
  const seenNow = new Set([...seen, ...shown.map((line) => line.key)]);

  /** Leaves the current page: its lines were seen. */
  const move = (next: Partial<View>) => {
    setSeen(new Set(seenNow));
    if (next.filter !== undefined) setChosenFilter(next.filter);
    if (next.query !== undefined) setQuery(next.query);
    setRequestedPage(next.page ?? 1);
  };

  if (!stage) return null;
  const purityQuestionOpen = stage.openQuestions.some((question) => question.kind === "PURITY");
  const newNames = newTypeNames(all, drafts, list);
  const options = typeOptions(list, newNames);
  const built = buildItemTypesPatch(all, drafts, list, seenNow, purityRows, read.answers);
  const changes = "changes" in built ? built.changes : 0;
  const pages = pageCount(visible.length, LINES_PER_PAGE);

  const setChoice = (key: string, choice: LineChoice) => {
    setError(null);
    setDrafts((previous) => ({ ...previous, types: { ...previous.types, [key]: choice } }));
  };

  async function save() {
    if (!lines) return;
    const result = buildItemTypesPatch(lines, drafts, list, seenNow, purityRows, read.answers);
    if ("problem" in result) {
      setError(result.problem);
      setWrong(new Set(result.keys));
      return;
    }
    if (result.changes === 0) return;
    setError(null);
    setWrong(new Set());
    const reply = await ctx.stageChange(() => importApi.answers(importId, result.patch));
    if (!reply) return;
    // On a failure (a 409 included) the choices stay, on screen and stored.
    const settled = settleSave(browserStorage(), importId, drafts, result.patch, reply);
    if (!reply.ok || settled === null) {
      if (!reply.ok && reply.code !== "CONFLICT") setError(messageFor(reply));
      return;
    }
    // What the owner chose went in this one request: the saved lines are read again. An unfinished choice was
    // not sent and stays, stored under the new revision.
    setDrafts(settled.drafts);
    setLinesRevision(settled.revision);
    setDraftNote(null);
    setSeen(new Set(seenNow));
  }

  return (
    <>
      <Card title="Item types">
        <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
          <p className="text-[13px] text-muted-foreground">
            Each line is one item name from your file. Choose the type it is: one you already have, or a new type. Then choose the metal
            where the file does not say, and the purity for each type and metal.
          </p>

          {draftNote && <InfoNote tone={draftNote === "cleared" ? "check" : undefined}>{DRAFT_TEXTS[draftNote]}</InfoNote>}

          {!itemTypesOpen(stage) && lines !== null && (
            <InfoNote>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                All item types are settled.
                <button type="button" className="inline-flex min-h-11 items-center gap-1 font-semibold underline" onClick={() => ctx.goTo("preview")}>
                  Go to preview <ArrowRight size={14} aria-hidden />
                </button>
              </span>
            </InfoNote>
          )}

          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor="item-types-search">Search item names</FieldLabel>
            <input
              id="item-types-search"
              type="search"
              className={inputClass}
              autoComplete="off"
              value={query}
              onChange={(event) => move({ query: event.target.value })}
            />
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show lines">
            {FILTERS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                aria-pressed={filter === entry.value}
                onClick={() => move({ filter: entry.value })}
                className={cn(
                  "min-h-11 rounded-full border px-4 text-[13px] font-semibold transition-colors",
                  filter === entry.value ? "border-primary bg-accent text-foreground" : "border-border bg-card text-muted-foreground hover:bg-accent",
                )}
              >
                {entry.label} ({n(all.filter((line) => inFilter(line, drafts, entry.value, list)).length)})
              </button>
            ))}
          </div>

          {failure && (
            <ErrorNote
              action={
                <button type="button" className="min-h-11 font-semibold underline" onClick={() => setRefresh((value) => value + 1)}>
                  Try again
                </button>
              }
            >
              {messageFor(failure)}
            </ErrorNote>
          )}

          {lines === null ? (
            <Skeleton className="h-64 w-full rounded-2xl" />
          ) : shown.length === 0 ? (
            <p className="text-[14px] text-muted-foreground">No lines match.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {shown.map((line) => (
                <LineCard
                  key={line.key}
                  line={line}
                  lines={all}
                  drafts={drafts}
                  list={list}
                  options={options}
                  marked={wrong.has(line.key)}
                  busy={ctx.busy}
                  onChoice={(choice) => setChoice(line.key, choice)}
                  onMetal={(metal) => setDrafts((previous) => ({ ...previous, metals: { ...previous.metals, [line.key]: metal } }))}
                />
              ))}
            </ul>
          )}

          {pages > 1 && (
            <div className="flex items-center justify-between gap-2">
              <button type="button" aria-label="Previous page" className={cn(btnSecondary, "px-3")} disabled={page <= 1} onClick={() => move({ page: page - 1 })}>
                <ChevronLeft size={16} aria-hidden />
              </button>
              <span className="text-[13px] font-semibold text-muted-foreground">
                Page {n(page)} of {n(pages)}
              </span>
              <button type="button" aria-label="Next page" className={cn(btnSecondary, "px-3")} disabled={page >= pages} onClick={() => move({ page: page + 1 })}>
                <ChevronRight size={16} aria-hidden />
              </button>
            </div>
          )}
        </div>
      </Card>

      {(purityRows.length > 0 || (purityQuestionOpen && all.length > 0)) && (
        <Card title="Purity">
          <div className="flex flex-col gap-3 px-5 pb-5 lg:px-6 lg:pb-6">
            {purityQuestionOpen ? (
              <InfoNote>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  Answer “How should purity be set?” on the Questions step first.
                  <button type="button" className="min-h-11 font-semibold underline" onClick={() => ctx.goTo("questions")}>
                    Open the questions
                  </button>
                </span>
              </InfoNote>
            ) : (
              <>
                <p className="text-[13px] font-semibold text-foreground">Purity for each item type and metal (percent, e.g. 91.6)</p>
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {purityRows.map((pair) => {
                    const key = purityKey(pair.itemType, pair.metal);
                    const id = `purity-${key.replace(/\W+/g, "-")}`;
                    return (
                      <li key={key} className="flex flex-col gap-1.5">
                        <FieldLabel htmlFor={id}>
                          {pair.itemType} · {METAL_LABEL[pair.metal]}
                        </FieldLabel>
                        <input
                          id={id}
                          className={inputClass}
                          inputMode="decimal"
                          autoComplete="off"
                          value={ownValue(drafts.purity, key) ?? ""}
                          onChange={(event) => setDrafts((previous) => ({ ...previous, purity: { ...previous.purity, [key]: event.target.value } }))}
                        />
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </Card>
      )}

      {error && <ErrorNote>{error}</ErrorNote>}

      <StickyActions stickyOnDesktop>
        <button type="button" className={btnPrimary} disabled={(changes === 0 && !("problem" in built)) || ctx.busy || lines === null} onClick={save}>
          {ctx.busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
          {changes === 0 ? "Save item types" : `Save item types (${plural(changes, "change", "changes")})`}
        </button>
      </StickyActions>
    </>
  );
}

function LineCard({
  line,
  lines,
  drafts,
  list,
  options,
  marked,
  busy,
  onChoice,
  onMetal,
}: {
  line: ItemTypeLine;
  lines: readonly ItemTypeLine[];
  drafts: Drafts;
  list: readonly ItemTypeEntry[];
  options: ReturnType<typeof typeOptions>;
  marked: boolean;
  busy: boolean;
  onChoice: (choice: LineChoice) => void;
  onMetal: (metal: "GOLD" | "SILVER") => void;
}) {
  const { choice, suggested } = shownChoice(line, drafts);
  const own = ownValue(drafts.types, line.key);
  // An unfinished choice is not an error: it is not saved until finished (its line says so).
  const unfinished = own !== undefined && isUnfinished(own) && isChanged(line, drafts);
  const problem = own === undefined || unfinished ? null : choiceProblem(own);
  const notes = lineNotes(line, lines, drafts, list);
  const changed = isChanged(line, drafts) || ownValue(drafts.metals, line.key) !== undefined;
  const auto = line.decided === "AUTO" && own === undefined;
  const nameId = `type-name-${line.key.replace(/\W+/g, "-")}-${line.exampleRows[0] ?? 0}`;
  const examples = `${line.rowCount === 1 ? "row" : "rows"} ${line.exampleRows.join(", ")}${line.rowCount > line.exampleRows.length ? " and more" : ""}`;

  return (
    <li className={cn("flex flex-col gap-3 rounded-[16px] border bg-card-alt p-4", marked || problem ? "border-risk-critical" : "border-border")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[15px] font-bold break-words text-foreground">{line.text}</p>
          {line.otherSpellings > 0 && (
            <p className="text-[12px] text-muted-foreground-subtle">and {plural(line.otherSpellings, "other spelling", "other spellings")}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {line.needsType && own === undefined && !suggested && <Chip tone="check">Needs a choice</Chip>}
          {suggested && <Chip>Suggested</Chip>}
          {auto && <Chip>Matched automatically</Chip>}
          {changed && <Chip tone={unfinished ? "check" : undefined}>{unfinished ? ITEM_TYPE_TEXTS.unfinishedChip : "Not saved"}</Chip>}
          <span className="text-[12px] text-muted-foreground-subtle">
            {plural(line.rowCount, "row", "rows")} · {examples}
          </span>
        </div>
      </div>
      {auto && line.labels.length > 1 && <p className="text-[12px] text-muted-foreground">{line.labels.join(", ")}</p>}

      <div className="grid grid-cols-2 gap-2" role="group" aria-label={`Type of ${line.text}`}>
        <OptionButton
          selected={choice?.mode === "EXISTING"}
          disabled={busy}
          onClick={() => onChoice({ mode: "EXISTING", label: choice?.mode === "EXISTING" ? choice.label : null })}
        >
          Existing type
        </OptionButton>
        <OptionButton selected={choice?.mode === "NEW"} disabled={busy} onClick={() => onChoice({ mode: "NEW", name: choice?.mode === "NEW" ? choice.name : line.cleaned })}>
          New type
        </OptionButton>
      </div>

      {choice?.mode === "EXISTING" && (
        <TypePicker
          label={`Type of ${line.text}`}
          value={choice.label ?? ""}
          options={options}
          disabled={busy}
          onChange={(label) => onChoice({ mode: "EXISTING", label })}
        />
      )}
      {choice?.mode === "NEW" && (
        <div className="flex flex-col gap-1.5">
          <FieldLabel htmlFor={nameId} hint="At most 50 characters. The item name stays as written in the file.">
            Name of the new type
          </FieldLabel>
          <input
            id={nameId}
            className={cn(inputClass, problem && "border-risk-critical")}
            autoComplete="off"
            maxLength={120}
            value={choice.name}
            aria-invalid={problem !== null || undefined}
            disabled={busy}
            onChange={(event) => onChoice({ mode: "NEW", name: event.target.value })}
          />
          {problem && <p className="text-[13px] font-semibold text-risk-critical-foreground">{problem}</p>}
          {unfinished && <p className="text-[13px] text-muted-foreground">{ITEM_TYPE_TEXTS.nameEmpty}</p>}
        </div>
      )}

      {line.needsMetal && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold text-foreground">Metal</span>
          <div className="grid grid-cols-2 gap-2" role="group" aria-label={`Metal of ${line.text}`}>
            {(["GOLD", "SILVER"] as const).map((metal) => (
              <OptionButton key={metal} selected={ownValue(drafts.metals, line.key) === metal} disabled={busy} onClick={() => onMetal(metal)}>
                {METAL_LABEL[metal]}
              </OptionButton>
            ))}
          </div>
        </div>
      )}

      {notes.map((note) => (
        <InfoNote key={note}>{note}</InfoNote>
      ))}
    </li>
  );
}

function Chip({ children, tone }: { children: React.ReactNode; tone?: "check" }) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[11px] font-bold",
        tone === "check" ? "bg-risk-medium-surface text-risk-medium-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}
