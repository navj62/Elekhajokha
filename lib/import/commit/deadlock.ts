// lib/import/commit/deadlock.ts
//
// Postgres resolves a deadlock by cancelling one of the two transactions with
// SQLSTATE 40P01. The cancelled one has written nothing, so it can simply run
// again. Undo and commit chunks do, a few times, before they give up. Only
// used around a whole transaction: never inside one.

import "server-only";

/** How often a transaction is run again after a deadlock. */
export const DEADLOCK_RETRIES = 3;

const DEADLOCK = "40P01";

/**
 * Whether Postgres cancelled this transaction to resolve a deadlock. With the
 * Neon adapter a model call throws the adapter's own error (`cause`), and a
 * raw query throws P2010 with that error in `meta.driverAdapterError`.
 */
export function isDeadlock(err: unknown): boolean {
  if (err === null || typeof err !== "object") return false;
  const { code, cause, meta } = err as { code?: unknown; cause?: unknown; meta?: { driverAdapterError?: { cause?: unknown } } };
  if (code === DEADLOCK) return true;
  return [cause, meta?.driverAdapterError?.cause].some((found) => {
    const inner = found as { code?: unknown; originalCode?: unknown } | null | undefined;
    return inner?.originalCode === DEADLOCK || inner?.code === DEADLOCK;
  });
}

/** A short random wait before retry number `attempt` (1, 2, 3), so two retrying transactions do not meet again. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return Math.round(50 + random() * 150 * attempt);
}

/**
 * Runs `run`, again up to DEADLOCK_RETRIES times while it fails with a deadlock. Any other error is
 * thrown at once. If `deadline` (absolute ms timestamp) is provided, a retry is skipped when
 * `Date.now()` is past it — so the total wall-clock time stays within the route's `maxDuration`.
 */
export async function retryOnDeadlock<T>(run: () => Promise<T>, deadline?: number): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      if (attempt > DEADLOCK_RETRIES || !isDeadlock(err)) throw err;
      if (deadline !== undefined && Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
    }
  }
}
