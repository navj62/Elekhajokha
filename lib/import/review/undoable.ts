// lib/import/review/undoable.ts
//
// Which of the shop's imports the list may offer Undo on. A read-only mirror of
// undo's own "which import" checks (lib/import/commit/store.ts, undoOnce), with
// no locks: undo itself re-checks everything under the shop's import lock, and
// its owner-action checks (payments, cash entries, changed rows, …) run only
// when Undo is pressed.
//
// Import X may be undone when:
//   - X is COMMITTED or FAILED;
//   - no other import of the shop is COMMITTING or FAILED;
//   - no other import that is not UNDONE or DISCARDED wrote its first record
//     after X wrote its first one. An import with no record compares as
//     "nothing", as in the SQL: a FAILED import that wrote nothing can always
//     be undone, and an import with no record is never "newer".

export type UndoableInput = { id: string; status: string };

export function undoableImportIds(
  imports: readonly UndoableInput[],
  firstRecordAt: ReadonlyMap<string, Date>,
): Set<string> {
  const live = imports.filter((entry) => entry.status !== "UNDONE" && entry.status !== "DISCARDED");
  const result = new Set<string>();
  for (const candidate of live) {
    if (candidate.status !== "COMMITTED" && candidate.status !== "FAILED") continue;
    const others = live.filter((entry) => entry.id !== candidate.id);
    if (others.some((entry) => entry.status === "COMMITTING" || entry.status === "FAILED")) continue;
    const mine = firstRecordAt.get(candidate.id);
    const newer =
      mine !== undefined &&
      others.some((entry) => {
        const theirs = firstRecordAt.get(entry.id);
        return theirs !== undefined && theirs.getTime() > mine.getTime();
      });
    if (!newer) result.add(candidate.id);
  }
  return result;
}
