// lib/import/ui/featureCache.ts
//
// The nav entry's "is import on for this shop?" answer, cached per signed-in
// Clerk user id (owner decision): signing out and in as another user asks the
// server again; the same user on another page does not. A failed check
// (network, 5xx) is not cached, so the next page asks again. Any answer other
// than 200 { enabled: true } means "off".

export type NavFeature = "import";

export type FeatureFetcher = () => Promise<boolean>;

export function createFeatureCache(fetcher: FeatureFetcher) {
  const answers = new Map<string, Promise<boolean>>();
  return {
    /** Whether import is on for this user; null user (signed out) is always off. */
    get(clerkUserId: string | null | undefined): Promise<boolean> {
      if (!clerkUserId) return Promise.resolve(false);
      const cached = answers.get(clerkUserId);
      if (cached) return cached;
      const pending = fetcher().then(
        (enabled) => enabled,
        () => {
          answers.delete(clerkUserId);
          return false;
        },
      );
      answers.set(clerkUserId, pending);
      return pending;
    },
    clear(): void {
      answers.clear();
    },
  };
}

/** The real check: 200 { enabled: true } is on; 404 is a cached "off"; anything else throws (not cached). */
export async function fetchImportEnabled(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const res = await fetchImpl("/api/import/enabled", { cache: "no-store" });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body: unknown = await res.json().catch(() => null);
  return body !== null && typeof body === "object" && (body as { enabled?: unknown }).enabled === true;
}
