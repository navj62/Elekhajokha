// lib/import/ui/typePicker.ts
//
// The item type picker's behaviour, kept apart from its markup so it can be
// tested without a browser (owner decision A8: fully usable from the keyboard,
// unlike ThemedSelect). A combobox: a search box over a list of options.
//  - ArrowDown / ArrowUp move through the options (ArrowDown opens it);
//  - Home / End go to the first / last option;
//  - Enter chooses the highlighted option;
//  - Escape closes without a change and gives the focus back to the button
//    (inside a Sheet it closes only the picker: trapEscape);
//  - Tab closes without a change and lets the focus move on;
//  - typing filters by labelKey (case, spacing and Unicode form do not matter).
// At most PICKER_CAP options are shown; the owner types to narrow the rest.
// Pure and client-safe.

import { labelKey } from "../stage/itemType";
import type { PickerOption } from "./itemTypeDrafts";

export type { PickerOption };

export const PICKER_CAP = 100;

export const PICKER_TEXTS = {
  search: "Type to search",
  none: "No type matches.",
  capped: (total: number) => `Showing ${PICKER_CAP} of ${total.toLocaleString("en-IN")}. Type to narrow the list.`,
} as const;

/** The options whose label contains the search, in list order; at most `cap` of them. */
export function filterOptions(options: readonly PickerOption[], query: string, cap = PICKER_CAP): { shown: PickerOption[]; total: number } {
  const wanted = labelKey(query);
  const all = wanted === "" ? [...options] : options.filter((option) => labelKey(option.label).includes(wanted));
  return { shown: all.slice(0, cap), total: all.length };
}

export type PickerState = { open: boolean; query: string; active: number };

export const CLOSED: PickerState = { open: false, query: "", active: 0 };

export type PickerEvent =
  /** The button was pressed: open, highlighting the current choice. */
  | { type: "open"; selected: number }
  | { type: "query"; query: string }
  | { type: "key"; key: string; count: number }
  | { type: "close" };

export type PickerStep = {
  state: PickerState;
  /** The index (in the shown options) to choose. */
  choose?: number;
  /** Give the focus back to the button. */
  restoreFocus?: boolean;
  /** The key was used: stop the browser's own handling of it. */
  handled?: boolean;
};

const clamp = (n: number, count: number) => Math.min(Math.max(n, 0), Math.max(count - 1, 0));

export function pickerStep(state: PickerState, event: PickerEvent): PickerStep {
  switch (event.type) {
    case "open":
      return { state: { open: true, query: "", active: Math.max(event.selected, 0) } };
    case "query":
      return { state: { ...state, open: true, query: event.query, active: 0 } };
    case "close":
      return { state: CLOSED };
    case "key": {
      const { key, count } = event;
      if (!state.open) {
        if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") return { state: { open: true, query: "", active: 0 }, handled: true };
        return { state };
      }
      switch (key) {
        case "ArrowDown":
          return { state: { ...state, active: clamp(state.active + 1, count) }, handled: true };
        case "ArrowUp":
          return { state: { ...state, active: clamp(state.active - 1, count) }, handled: true };
        case "Home":
          return { state: { ...state, active: 0 }, handled: true };
        case "End":
          return { state: { ...state, active: clamp(count - 1, count) }, handled: true };
        case "Enter":
          return count > 0 ? { state: CLOSED, choose: clamp(state.active, count), restoreFocus: true, handled: true } : { state, handled: true };
        case "Escape":
          return { state: CLOSED, restoreFocus: true, handled: true };
        case "Tab":
          return { state: CLOSED };
        default:
          return { state };
      }
    }
  }
}

/**
 * Escape inside an open picker closes only the picker. A Sheet (Radix Dialog)
 * listens for Escape on `document` in the capture phase, so it would close the
 * whole sheet, and its unsaved edits, before the picker's own key handler runs.
 * This listens on `window` in the capture phase, which comes first, and stops
 * the event there when it starts inside the picker. Returns the remover.
 */
export function trapEscape(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  isInside: (eventTarget: EventTarget | null) => boolean,
  onEscape: () => void,
): () => void {
  const listener = (event: Event) => {
    if ((event as KeyboardEvent).key !== "Escape" || !isInside(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    onEscape();
  };
  target.addEventListener("keydown", listener, { capture: true });
  return () => target.removeEventListener("keydown", listener, { capture: true });
}
