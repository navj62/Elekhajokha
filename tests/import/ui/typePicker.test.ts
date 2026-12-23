// The item type picker from the keyboard (owner decision A8): arrows, Home,
// End, Enter, Escape, Tab, and search by name. Pure.

import { describe, expect, it } from "vitest";
import { CLOSED, PICKER_CAP, filterOptions, pickerStep, trapEscape, type PickerOption } from "../../../lib/import/ui/typePicker";

const options: PickerOption[] = ["Chain", "Anklet", "Earrings", "Nath Set", "कड़ा Set"].map((label, i) => ({ value: label, label, group: i < 3 ? "Standard types" : "Your types" }));

describe("search", () => {
  it("by name, ignoring case, spacing and Unicode form, in list order", () => {
    expect(filterOptions(options, "  SET ").shown.map((option) => option.label)).toEqual(["Nath Set", "कड़ा Set"]);
    expect(filterOptions(options, "कड़ा".normalize("NFD")).shown.map((option) => option.label)).toEqual(["कड़ा Set"]);
    expect(filterOptions(options, "").total).toBe(5);
    expect(filterOptions(options, "zzz")).toEqual({ shown: [], total: 0 });
  });

  it("shows at most 100 and tells how many there are", () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ value: `T${i}`, label: `Type ${i}`, group: "New in this import" }));
    const { shown, total } = filterOptions(many, "type");
    expect(shown).toHaveLength(PICKER_CAP);
    expect(total).toBe(250);
  });
});

describe("keys", () => {
  const open = { open: true, query: "", active: 0 };
  const key = (state: typeof open, k: string, count = 5) => pickerStep(state, { type: "key", key: k, count });

  it("ArrowDown opens a closed picker; arrows move and stop at the ends", () => {
    expect(key(CLOSED, "ArrowDown").state.open).toBe(true);
    expect(key(open, "ArrowDown").state.active).toBe(1);
    expect(key({ ...open, active: 4 }, "ArrowDown").state.active).toBe(4);
    expect(key(open, "ArrowUp").state.active).toBe(0);
    expect(key({ ...open, active: 3 }, "ArrowUp").state.active).toBe(2);
  });

  it("Home and End go to the first and the last option", () => {
    expect(key({ ...open, active: 3 }, "Home").state.active).toBe(0);
    expect(key(open, "End").state.active).toBe(4);
  });

  it("Enter chooses the highlighted option, closes and gives the focus back", () => {
    expect(key({ ...open, active: 2 }, "Enter")).toEqual({ state: CLOSED, choose: 2, restoreFocus: true, handled: true });
    expect(key(open, "Enter", 0)).toEqual({ state: open, handled: true });
  });

  it("Escape closes without a change and gives the focus back; Tab closes and lets the focus move on", () => {
    expect(key({ ...open, active: 2 }, "Escape")).toEqual({ state: CLOSED, restoreFocus: true, handled: true });
    expect(key(open, "Tab")).toEqual({ state: CLOSED });
  });

  it("typing filters and highlights the first match; opening highlights the current choice", () => {
    expect(pickerStep({ ...open, active: 3 }, { type: "query", query: "set" }).state).toEqual({ open: true, query: "set", active: 0 });
    expect(pickerStep(CLOSED, { type: "open", selected: 2 }).state).toEqual({ open: true, query: "", active: 2 });
    expect(pickerStep(CLOSED, { type: "open", selected: -1 }).state.active).toBe(0);
  });
});

describe("Escape inside a Sheet (trapEscape)", () => {
  const press = (target: EventTarget, key: string) => {
    const event = new Event("keydown", { bubbles: true, cancelable: true }) as Event & { key: string };
    Object.defineProperty(event, "key", { value: key });
    target.dispatchEvent(event);
    return event;
  };

  it("an Escape that starts in the picker closes only the picker: the sheet's own Escape listener never runs", () => {
    const win = new EventTarget();
    let pickerClosed = 0;
    let sheetClosed = 0;
    const remove = trapEscape(win, (target) => target === win, () => (pickerClosed += 1));
    // The Sheet's listener comes later in the capture path (Radix listens on document).
    win.addEventListener("keydown", (event) => {
      if ((event as Event & { key: string }).key === "Escape") sheetClosed += 1;
    }, { capture: true });
    const event = press(win, "Escape");
    expect(pickerClosed).toBe(1);
    expect(sheetClosed).toBe(0);
    expect(event.defaultPrevented).toBe(true);
    remove();
    press(win, "Escape");
    expect(pickerClosed).toBe(1);
    expect(sheetClosed).toBe(1);
  });

  it("an Escape outside the picker, and other keys, pass through", () => {
    const win = new EventTarget();
    let pickerClosed = 0;
    let reached = 0;
    trapEscape(win, () => false, () => (pickerClosed += 1));
    win.addEventListener("keydown", () => (reached += 1), { capture: true });
    press(win, "Escape");
    const inside = new EventTarget();
    trapEscape(inside, () => true, () => (pickerClosed += 1));
    inside.addEventListener("keydown", () => (reached += 1));
    press(inside, "ArrowDown");
    expect(pickerClosed).toBe(0);
    expect(reached).toBe(2);
  });
});
