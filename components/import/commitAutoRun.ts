// Imports whose commit was just started from this page. The commit panel runs
// the chunk loop on its own only for these; an import found COMMITTING any
// other way (a reopened tab, another device) gets a "Continue import" button
// instead, so a stale page never starts writing without the owner.

const started = new Set<string>();

export function markAutoRun(importId: string): void {
  started.add(importId);
}

/** Whether the mark is there, without removing it. */
export function hasAutoRun(importId: string): boolean {
  return started.has(importId);
}

/** True once per start: the mark is removed when read. */
export function takeAutoRun(importId: string): boolean {
  return started.delete(importId);
}
