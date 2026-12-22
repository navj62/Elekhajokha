// lib/requireSubscription.ts
//
// Server-side subscription gate for main app API routes.
//
// Call once per restricted handler, right after the standard auth() → user
// lookup, before any domain logic:
//
//   const block = requireSubscription(user);
//   if (block) return block;
//
// Returns null when the user has access; returns a ready NextResponse (402/403)
// when they don't.
//
// Decision rules live in lib/import/subscription.ts → evaluateImportAccess.
// Both this helper and the import routes share that function so the rules
// never diverge. If the access rules in app/api/access/route.ts change,
// change them in evaluateImportAccess too.

import "server-only";
import { NextResponse } from "next/server";
import {
  evaluateImportAccess,
  type ImportAccessUser,
} from "@/lib/import/subscription";

export type SubscriptionCheckUser = ImportAccessUser;

/**
 * The Prisma select fields required by requireSubscription.
 * Spread into any route's user findUnique select alongside existing fields:
 *
 *   select: { id: true, ...SUBSCRIPTION_SELECT }
 */
export const SUBSCRIPTION_SELECT = {
  subscriptionStatus:    true,
  subscriptionEndDate:   true,
  subscriptionCreatedAt: true,
  lastGraceExpiredAt:    true,
  isActive:              true,
  deletedAt:             true,
} as const;

/**
 * Returns null when the user has an active/trial/processing subscription.
 * Returns a 402 or 403 NextResponse when they don't — the caller returns it
 * immediately. Never throws, never makes DB writes, never calls Razorpay.
 */
export function requireSubscription(user: SubscriptionCheckUser): NextResponse | null {
  const access = evaluateImportAccess(user, new Date());

  if (access.status === "account_suspended") {
    return NextResponse.json(
      { error: "Forbidden", code: "ACCOUNT_SUSPENDED" },
      { status: 403 }
    );
  }

  if (!access.hasAccess) {
    return NextResponse.json(
      { error: "Subscription required", code: "SUBSCRIPTION_REQUIRED" },
      { status: 402 }
    );
  }

  return null;
}
