"use client";

// Item setup: every item text that has no catalogue type (and/or no metal),
// and, when purity is asked per type, each type-and-metal pair without one.
// Nothing is pre-selected except the documented hint (tops → Earrings), which
// is marked "Suggested" and stays the owner's to change. One Save button.

import { useEffect, useState } from "react";
import { Card, btnPrimary } from "@/components/ui/DetailParts";
import { ThemedSelect } from "@/components/ui/ThemedSelect";
import { cn } from "@/lib/utils";
import { importApi } from "@/lib/import/ui/api";
import {
  MAX_TYPE_LABEL,
  buildItemSetupPatch,
  canCreateType,
  initialItemSetupDrafts,
  purityKey,
  type ItemSetupDraft,
  type PurityDraft,
} from "@/lib/import/ui/answerOptions";
import { messageFor } from "@/lib/import/ui/messages";
import type { CatalogueType, FileQuestion } from "@/lib/import/ui/types";
import type { FlowContext } from "./ImportFlow";
import { ErrorNote, FieldLabel, OptionButton, inputClass } from "./parts";

const CREATE = "__create__";
const UNCHOSEN = "";
const METAL_LABEL = { GOLD: "Gold", SILVER: "Silver" } as const;

export default function ItemSetupTable({ ctx, question }: { ctx: FlowContext; question: FileQuestion }) {
  const rows = question.itemRows ?? [];
  const purityRows = question.purityRows ?? [];
  const suggestions = initialItemSetupDrafts(rows);
  // Only the owner's own choices; a line without one shows its suggestion, if any.
  const [drafts, setDrafts] = useState<Record<string, ItemSetupDraft>>({});
  const [purity, setPurity] = useState<PurityDraft>({});
  const [catalogue, setCatalogue] = useState<CatalogueType[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const result = await importApi.itemTypes();
      if (live && result.ok) setCatalogue([...result.data.defaults, ...result.data.custom]);
    })();
    return () => {
      live = false;
    };
  }, []);

  const effective: Record<string, ItemSetupDraft> = {};
  for (const row of rows) {
    const own = drafts[row.key];
    effective[row.key] = own ?? suggestions[row.key] ?? {};
  }

  const built = buildItemSetupPatch(rows, effective, purityRows, purity, ctx.read.answers);
  const filled = "filled" in built ? built.filled : 0;

  async function save() {
    if ("problem" in built) {
      setError(built.problem);
      return;
    }
    if (built.filled === 0) return;
    setError(null);
    const result = await ctx.stageChange(() => importApi.answers(ctx.importId, built.patch));
    if (!result) return;
    if (!result.ok) {
      if (result.code !== "CONFLICT") setError(messageFor(result));
      return;
    }
    // Saved lines leave the table; keep the owner's choices on the lines still open.
    setPurity({});
  }

  const typeOptions = (text: string, current: ItemSetupDraft["type"]) => {
    const options = catalogue.map((entry) => ({
      value: `map:${entry.label}`,
      label: entry.label,
      group: entry.isDefault ? "Standard types" : "Your types",
    }));
    // The current choice is always listed, even before the catalogue has loaded.
    if (current?.action === "MAP" && !options.some((option) => option.label === current.label)) {
      options.unshift({ value: `map:${current.label}`, label: current.label, group: "Standard types" });
    }
    if (canCreateType(text)) options.push({ value: CREATE, label: `Create new type “${text.trim()}”`, group: "New" });
    return options;
  };

  return (
    <Card title="Item setup">
      <div className="flex flex-col gap-4 px-5 pb-5 lg:px-6 lg:pb-6">
        <p className="text-[13px] text-muted-foreground">
          These item names are not in your list of item types yet. Choose the type each one is, or create it as a new type. Choose the
          metal where the file does not say.
        </p>

        {rows.length > 0 && (
          <ul className="flex flex-col gap-3">
            {rows.map((row) => {
              const draft = effective[row.key] ?? {};
              const suggested = drafts[row.key] === undefined && suggestions[row.key] !== undefined;
              const typeValue = draft.type ? (draft.type.action === "CREATE" ? CREATE : `map:${draft.type.label}`) : UNCHOSEN;
              return (
                <li key={row.key} className="flex flex-col gap-3 rounded-[16px] border border-border bg-card-alt p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[15px] font-bold break-words text-foreground">{row.text}</span>
                    <span className="text-[12px] text-muted-foreground-subtle">
                      {row.rowCount.toLocaleString("en-IN")} {row.rowCount === 1 ? "row" : "rows"}
                    </span>
                  </div>
                  {row.needsType && (
                    <div className="flex flex-col gap-1.5">
                      <span className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                        Item type
                        {suggested && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-bold text-muted-foreground">Suggested</span>}
                      </span>
                      <ThemedSelect
                        value={typeValue}
                        placeholder="Choose a type"
                        onChange={(value) => {
                          setError(null);
                          setDrafts((previous) => ({
                            ...previous,
                            [row.key]: {
                              ...(previous[row.key] ?? effective[row.key] ?? {}),
                              type: value === CREATE ? { action: "CREATE", label: row.text.trim() } : { action: "MAP", label: value.slice(4) },
                            },
                          }));
                        }}
                        options={typeOptions(row.text, draft.type)}
                      />
                      {!canCreateType(row.text) && (
                        <p className="text-[12px] text-muted-foreground-subtle">
                          This name is longer than {MAX_TYPE_LABEL} characters, so it cannot become a new type. Choose an existing type.
                        </p>
                      )}
                    </div>
                  )}
                  {row.needsMetal && (
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[13px] font-semibold text-foreground">Metal</span>
                      <div className="grid grid-cols-2 gap-2" role="group" aria-label={`Metal of ${row.text}`}>
                        {(["GOLD", "SILVER"] as const).map((metal) => (
                          <OptionButton
                            key={metal}
                            selected={draft.metal === metal}
                            disabled={ctx.busy}
                            onClick={() =>
                              setDrafts((previous) => ({ ...previous, [row.key]: { ...(previous[row.key] ?? effective[row.key] ?? {}), metal } }))
                            }
                          >
                            {METAL_LABEL[metal]}
                          </OptionButton>
                        ))}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {purityRows.length > 0 && (
          <div className="flex flex-col gap-3">
            <p className="text-[13px] font-semibold text-foreground">Purity for each item type and metal (percent, e.g. 91.6)</p>
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {purityRows.map((pair) => {
                const id = `purity-${pair.itemType}-${pair.metal}`;
                const key = purityKey(pair.itemType, pair.metal);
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
                      value={purity[key] ?? ""}
                      onChange={(event) => setPurity((previous) => ({ ...previous, [key]: event.target.value }))}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {error && <ErrorNote>{error}</ErrorNote>}

        <button type="button" className={cn(btnPrimary, "self-start")} disabled={filled === 0 || ctx.busy} onClick={save}>
          {filled === 0 ? "Save item setup" : `Save item setup (${filled.toLocaleString("en-IN")} ${filled === 1 ? "choice" : "choices"})`}
        </button>
      </div>
    </Card>
  );
}
