// The item type picker from the keyboard (owner decision A8): arrows, Home,
// End, Enter, Escape, Tab, and search by name. Pure.

import { describe, expect, it } from "vitest";
import { CLOSED, PICKER_CAP, filterOptions, pickerStep, type PickerOption } from "../../../lib/import/ui/typePicker";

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
