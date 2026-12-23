"use client";

// The item type picker of the import screens (owner decision A8): the shared
// list (D3) with a search box, fully usable from the keyboard. A combobox
// (WAI-ARIA): the button opens a search box over a listbox; arrows move,
// Home / End jump, Enter chooses, Escape closes and gives the focus back, Tab
// moves on. Inside a Sheet, Escape closes only the picker (trapEscape).
// Looks like the app's ThemedSelect, which cannot be opened from the keyboard
// (docs/import-notes.md, "Found, not fixed"). The behaviour lives in
// lib/import/ui/typePicker.ts (tested there).

import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { CLOSED, PICKER_CAP, PICKER_TEXTS, type PickerOption, type PickerState, filterOptions, pickerStep, trapEscape } from "@/lib/import/ui/typePicker";
import { labelKey } from "@/lib/import/stage/itemType";

export default function TypePicker({
  value,
  onChange,
  options,
  label,
  placeholder = "Choose a type",
  disabled,
  invalid,
}: {
  /** The chosen type's label, or "" for none. */
  value: string;
  onChange: (label: string) => void;
  options: readonly PickerOption[];
  /** The field's name for screen readers. */
  label: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [state, setState] = useState<PickerState>(CLOSED);
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (at: number) => `${id}-option-${at}`;

  const { shown, total } = filterOptions(options, state.query);
  const chosen = value === "" ? -1 : shown.findIndex((option) => labelKey(option.label) === labelKey(value));

  // Clicking outside closes without a change.
  useEffect(() => {
    if (!state.open) return;
    const away = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setState(CLOSED);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [state.open]);

  // Escape inside the open picker closes only the picker, also inside a Sheet (which would close itself first).
  useEffect(() => {
    if (!state.open) return;
    return trapEscape(
      window,
      (target) => target instanceof Node && box.current !== null && box.current.contains(target),
      () => {
        setState(CLOSED);
        button.current?.focus();
      },
    );
  }, [state.open]);

  // The highlighted option stays in view while the arrows move.
  useEffect(() => {
    if (state.open) document.getElementById(`${id}-option-${state.active}`)?.scrollIntoView({ block: "nearest" });
  }, [id, state.open, state.active]);

  const choose = (at: number) => {
    const option = shown[at];
    if (option) onChange(option.value);
    setState(CLOSED);
    button.current?.focus();
  };

  const onKey = (event: React.KeyboardEvent) => {
    const step = pickerStep(state, { type: "key", key: event.key, count: shown.length });
    if (step.handled) event.preventDefault();
    setState(step.state);
    if (step.choose !== undefined) choose(step.choose);
    else if (step.restoreFocus) button.current?.focus();
  };

  // Groups in list order, each option keeping its index in `shown`.
  const groups: { name: string; items: { option: PickerOption; at: number }[] }[] = [];
  shown.forEach((option, at) => {
    const last = groups[groups.length - 1];
    if (last && last.name === option.group) last.items.push({ option, at });
    else groups.push({ name: option.group, items: [{ option, at }] });
  });

  return (
    <div ref={box} className="relative w-full">
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-label={value === "" ? label : `${label}: ${value}`}
        onClick={() => setState(state.open ? CLOSED : pickerStep(state, { type: "open", selected: chosen }).state)}
        onKeyDown={(event) => {
          if (!state.open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setState(pickerStep(state, { type: "open", selected: chosen }).state);
          }
        }}
        className={cn(
          "flex min-h-12 w-full items-center justify-between rounded-[12px] border bg-card-alt px-3.5 text-left text-[15px] transition-all outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          state.open ? "border-ring bg-card ring-2 ring-ring" : "border-border hover:border-ring",
          invalid && "border-risk-critical",
        )}
      >
        <span className={cn("truncate pr-2", value === "" ? "text-muted-foreground-subtle" : "text-foreground")}>{value === "" ? placeholder : value}</span>
        <ChevronDown size={16} aria-hidden className={cn("shrink-0 text-muted-foreground-subtle transition-transform duration-200", state.open && "rotate-180 text-primary")} />
      </button>

      {state.open && (
        <div className="absolute right-0 left-0 z-50 mt-1.5 overflow-hidden rounded-[14px] border border-border bg-popover shadow-(--card-shadow)">
          <div className="border-b border-border p-2">
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-label={`${label}: ${PICKER_TEXTS.search}`}
              aria-activedescendant={shown.length > 0 ? optionId(state.active) : undefined}
              placeholder={PICKER_TEXTS.search}
              className="min-h-11 w-full rounded-[10px] border border-input bg-card px-3 text-[15px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              value={state.query}
              onChange={(event) => setState(pickerStep(state, { type: "query", query: event.target.value }).state)}
              onKeyDown={onKey}
            />
          </div>
          <ul id={listId} role="listbox" aria-label={label} className="max-h-[280px] overflow-y-auto py-1.5">
            {shown.length === 0 && <li className="px-3.5 py-2.5 text-[14px] text-muted-foreground">{PICKER_TEXTS.none}</li>}
            {groups.map((group) => (
              <li key={group.name} role="presentation">
                <div aria-hidden className="bg-card-alt/80 px-3.5 py-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground-subtle uppercase">
                  {group.name}
                </div>
                <ul role="group" aria-label={group.name}>
                  {group.items.map(({ option, at }) => {
                    const selected = at === chosen;
                    const active = at === state.active;
                    return (
                      <li
                        key={option.value}
                        id={optionId(at)}
                        role="option"
                        aria-selected={selected}
                        // Keep the focus in the search box while clicking.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(at)}
                        className={cn(
                          "flex cursor-pointer items-center justify-between px-3.5 py-2.5 text-[14.5px] transition-colors",
                          selected ? "bg-primary font-medium text-primary-foreground" : active ? "bg-muted text-primary" : "text-foreground hover:bg-muted",
                        )}
                      >
                        <span className="truncate pr-2">{option.label}</span>
                        {selected && <Check size={16} aria-hidden className="shrink-0" />}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {total > PICKER_CAP && <p className="border-t border-border px-3.5 py-2 text-[12px] text-muted-foreground-subtle">{PICKER_TEXTS.capped(total)}</p>}
        </div>
      )}
    </div>
  );
}
