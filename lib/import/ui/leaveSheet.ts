// lib/import/ui/leaveSheet.ts
//
// The "Leave without saving?" sheet of the Item types step. What it says
// depends on whether the unsaved choices are kept in this tab (owner decision
// O1): kept ones come back with the step, others are lost. Pure, client-safe.

/** What the Item types step tells the page about its unsaved choices. */
export type Unsaved = {
  count: number;
  /** They are in this tab's storage as they stand now. */
  kept: boolean;
};

export const LEAVE_TEXTS = {
  title: "Leave without saving?",
  body: ({ count, kept }: Unsaved) =>
    kept
      ? "Your choices are not saved to the import yet. They are kept in this tab until you come back, unless the import changes."
      : `You have ${count.toLocaleString("en-IN")} unsaved ${count === 1 ? "change" : "changes"} on the Item types step. They are lost if you leave now.`,
  stay: "Stay on this step",
  leave: "Leave without saving",
} as const;
