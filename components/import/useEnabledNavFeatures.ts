"use client";

// The nav features that are on for the signed-in shop. Today only "import":
// the server decides (GET /api/import/enabled: master switch + the shop's
// Clerk id on IMPORT_ENABLED_SHOP_IDS). The answer is cached per Clerk user
// id for the life of the page, so moving between pages asks once, and signing
// in as another user asks again. Until the answer arrives, and on any failure,
// no feature is on: the entry is never shown to a shop that may not have it.

import { useEffect, useState } from "react";
import { useUser } from "@clerk/nextjs";
import type { NavFeature } from "@/components/layout/navConfig";
import { createFeatureCache, fetchImportEnabled } from "@/lib/import/ui/featureCache";

const cache = createFeatureCache(() => fetchImportEnabled());

const NONE: readonly NavFeature[] = [];
const IMPORT_ON: readonly NavFeature[] = ["import"];

export function useEnabledNavFeatures(): readonly NavFeature[] {
  const { isLoaded, isSignedIn, user } = useUser();
  const userId = isLoaded && isSignedIn ? (user?.id ?? null) : null;
  const [answer, setAnswer] = useState<{ userId: string; enabled: boolean } | null>(null);

  useEffect(() => {
    if (userId === null) return;
    let live = true;
    void cache.get(userId).then((enabled) => {
      if (live) setAnswer({ userId, enabled });
    });
    return () => {
      live = false;
    };
  }, [userId]);

  // An answer for another (earlier) user never applies.
  return userId !== null && answer?.userId === userId && answer.enabled ? IMPORT_ON : NONE;
}
