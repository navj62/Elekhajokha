// lib/import/ui/mutationGate.ts
//
// One change at a time per import. Every request that changes an import
// (answer, edit, exclude, place, confirm mapping, commit, resume, undo) goes
// through the import's gate: while one runs, further taps are ignored (the
// buttons are disabled too). Within one tab, our own requests therefore never
// overlap, except one we lost track of: a request whose reply never arrived
// (network failure) may still be running on the server. A 409 CONFLICT within
// a minute of such a request is ours: the page reloads quietly. Any other
// CONFLICT came from somewhere else (another tab or device) and is announced.

import type { ApiResult } from "./api";

/** Longer than any server function may run (60 s). */
export const UNSETTLED_WINDOW_MS = 65_000;

export type ConflictSource = "OWN" | "OTHER";

export class MutationGate {
  private running = false;
  private lostAt: number | null = null;
  private readonly listeners = new Set<(busy: boolean) => void>();

  constructor(private readonly clock: () => number = Date.now) {}

  get busy(): boolean {
    return this.running;
  }

  /** Subscribe to busy changes (for disabling controls). Returns the unsubscribe function. */
  subscribe(listener: (busy: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(busy: boolean) {
    this.running = busy;
    for (const listener of this.listeners) listener(busy);
  }

  /** Runs `request` unless another one is running; then returns "busy" and does nothing. */
  async run<T>(request: () => Promise<ApiResult<T>>): Promise<ApiResult<T> | "busy"> {
    if (this.running) return "busy";
    this.set(true);
    try {
      const result = await request();
      if (!result.ok && result.code === "NETWORK") this.lostAt = this.clock();
      return result;
    } finally {
      this.set(false);
    }
  }

  /** Whose CONFLICT this is: ours when a request of ours may still be running on the server. */
  conflictSource(): ConflictSource {
    return this.lostAt !== null && this.clock() - this.lostAt < UNSETTLED_WINDOW_MS ? "OWN" : "OTHER";
  }
}
