# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

E-Lekha-Jokha is a Next.js 16 (App Router) SaaS for gold/silver pawnbrokers (pledge shops) in India. Shop owners record customer pledges of gold/silver jewellery against loans, track accruing interest, monitor loan-to-value (LTV) risk against live metal prices, manage an inventory of items acquired through pledge sales/forfeitures and direct purchases, track tasks, and share a read-only portal with each customer. Access is gated behind a Razorpay subscription. UI strings and printed receipts are largely in Hindi.

## Invariants (do not violate)

These are hard rules. When editing or reviewing code, treat any violation as a bug. Each has been the source of a real incident in this codebase.

1. **Tenant scoping.** Every Prisma query touching `Customer`, `Pledge`, `PledgeItem`, `Transaction`, `PledgeAudit`, `PledgeAlert`, `FinancialSnapshot`, or `InventoryItem` MUST be scoped to the authenticated internal `user.id`. For nested resources, enforce ownership through the relation (e.g. `where: { id: pledgeId, customer: { userId: user.id } }`). NEVER trust an `id` from the request body, params, or query for ownership — resolve the user from `auth()` → `prisma.user.findUnique({ where: { clerkUserId } })` → `user.id`, and scope by that. (A receipt route once queried `{ id: pledgeId, customerId }` with no `userId` link — a cross-tenant PII leak. Do not reintroduce this pattern.)

2. **Money & weight precision.** Money is `Decimal` in the DB. `Number(...)` conversion is acceptable for display formatting and read-only computed responses (e.g. `/api/access` days-left, financial-summary aggregates that are never written back). It is NOT acceptable for values that accrue or persist — keep interest accrual, compounding, and stored balances in `Prisma.Decimal` end to end. When summing per-item weights into `netWeightOfGold`/`netWeightOfSilver`, round each item to 3 dp THEN sum (round-then-sum), to match the stored per-item values — never sum raw products and round once.

3. **Server-derived valuation inputs.** `netWeightOfMetal` per `PledgeItem` is computed server-side as `round(netWeight × purity/100, 3dp)` — NEVER trusted from the client. The same rule applies to `InventoryItem.netWeightOfGold`/`netWeightOfSilver` on direct purchases: derived server-side as `round(grossWeight × purity/100, 3dp)` and never accepted from the client. These values drive market value → LTV → risk tier → alerts, so client-asserted values are financial-integrity holes. The pledge create path and the inventory direct-purchase POST are the ONLY write paths for weights; if you ever add an edit path, it MUST re-derive these values the same way.

4. **Auth resolution.** API handlers resolve identity via `auth()` → `prisma.user.findUnique({ where: { clerkUserId } })` → internal `user.id`. Do not skip the DB resolution and scope domain tables by `clerkUserId` directly.

5. **Webhook signature verification is mandatory.** `/api/webhook/razorpay` MUST HMAC-verify `x-razorpay-signature` before acting; `/api/webhook/register` (Svix) MUST verify its Svix signature. No webhook mutates state on an unverified payload.

6. **Constant-time secret comparison + fail closed.** All shared-secret checks (`CRON_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, Razorpay signature) use `constantTimeEqual` from [lib/constantTimeEqual.ts](lib/constantTimeEqual.ts), and MUST reject when the secret env var is falsy (empty string included). Never use `!==`/`===` on a secret, and never use a non-null assertion (`!`) on a secret env var — an empty-string secret with `createHmac("", ...)` fails OPEN.

7. **Customer portal is a separate trust boundary.** `/view/[token]` and `/api/portal-status/[token]` are unauthenticated and token-in-URL. They expose only that one customer's read-only data, must respect `isPortalBlocked`, and must never leak owner-level or cross-customer fields.

8. **Single source of truth for money owed.** Amount owed is always computed via `calculateHybridInterest` ([lib/interest.ts](lib/interest.ts)). Do not reimplement interest math inline. Risk tiers come from `getRiskTier` in [lib/calculateLTV.ts](lib/calculateLTV.ts) — do not redefine them locally with divergent values or label strings.

9. **Prisma client.** Always import the singleton from [lib/prisma.ts](lib/prisma.ts). Never `new PrismaClient()`.

10. **Subscription state writes are deterministic.** `subscriptionEndDate` is always sourced from Razorpay's `current_end` (both in `/api/verify-payment` and the webhook), never computed locally as `+6mo/+1yr`. When writing `subscriptionStatus: "created"`, you MUST also write `subscriptionCreatedAt` in the same operation — a null timestamp on a `created` row locks the user out (see Subscriptions below).

11. **Inventory acquisition snapshots are immutable.** `InventoryItem.amountOwedAt` is computed via `calculateHybridInterest` at the exact sale/acquisition date and stored ONCE. Never recompute it, never overwrite it, and never derive it from `Pledge.receivableAmount`. Net position (`acquiredCost - amountOwedAt`) and sale profit (`soldPrice - acquiredCost`) are ALWAYS derived at display time — never stored as fields. `InventoryItem.netWeightOfGold`/`netWeightOfSilver` are also immutable after creation.

12. **SOLD and RELEASED audit rows are structurally indistinguishable.** When a pledge is added to inventory, its `PledgeAudit` row (`action: "SOLD"`) mirrors the RELEASED audit row field-for-field: same `CALCULATION_VERSION`, same `Prisma.Decimal` wrapping, same null-guarded metal-price/market-value/LTV snapshot pattern. The only difference is the `action` field. Reporting code relies on this parity.
13. **Every money action writes exactly one cash entry, in the same transaction as the action.** Pledge create, release (single and bulk), sell-to-inventory, inventory buy, inventory sell, and a part-payment/top-up `Transaction` each write their `CashEntry` through `recordCashEntries` ([lib/cashBook.ts](lib/cashBook.ts)) inside the action's own `$transaction` — never after it, never in a second request. If the action rolls back, so does the entry; if the entry can't be written (day closed, unique index), the action rolls back too. Unique indexes `(pledgeId, kind)`, `(inventoryItemId, kind)`, `transactionId`, `reversesEntryId` enforce "one per action" at the DB. Any new money-moving write path MUST do the same. See Cash book below.

## Commands

```bash
npm run dev       # Next dev server on http://localhost:3000
npm run build     # prisma generate && next build
npm run start     # production server
npm run lint      # eslint (flat config, eslint-config-next) — strict local config
npx eslint . --config eslint.config.ci.mjs   # the config CI actually runs
npx tsc --noEmit  # typecheck — the PRIMARY verification gate
npm test          # vitest — unit tests for interest / LTV / customer-risk pure logic

npx prisma generate          # regenerate the Prisma client
npx prisma migrate dev       # apply/create migrations (dev)
npx prisma migrate deploy    # apply pending migrations — dev by default; for production see "Running against production deliberately"
npx prisma studio            # inspect the DB
npx prisma db seed           # runs tsx prisma/seed-defaults.ts (idempotently seeds the 10 default PledgeItemType rows)
```

A test runner IS configured: `npm test` runs **vitest** (`vitest run`) over four test files in `tests/` — `interest.test.ts`, `calculateLTV.test.ts`, `customerRiskScore.test.ts` (pure financial/risk logic) and `evaluateRiskCheckpoint.test.ts` (the evaluate-risk route's checkpoint/lock/resume behaviour, run against an in-memory `vi.mock("@/lib/prisma")` fake — the only route-level test). There is no integration/E2E coverage against a real DB. After any change, run `npx tsc --noEmit` (the PRIMARY gate), `npm run lint`, and `npm test`; for build-time issues (dynamic imports, server/client boundaries) run `npm run build`. For flows that touch payment or the DB, verify manually in `prisma studio` — typecheck + unit tests passing is necessary but not sufficient.

### CI ([.github/workflows/ci.yml](.github/workflows/ci.yml))
Runs on push and PR to `main`. Header comment states the scope plainly: *"Correctness gate only: typecheck + test + lint. No build, deploy, or secrets."* Steps: checkout → Node 22 (npm cache keyed off `package-lock.json`) → `npm ci` → `npx prisma generate` → `npx tsc --noEmit` → `npm test` → `npx eslint . --config eslint.config.ci.mjs`.

Two things to know before editing it:
- **`prisma generate` needs a `DATABASE_URL` present even though it never connects.** The step passes a throwaway localhost value, because `prisma.config.ts` resolves `DATABASE_URL` at module load. Prisma Client isn't committed, so without this step `tsc --noEmit` fails on a clean checkout.
- **CI lints with `eslint.config.ci.mjs`, not `eslint.config.mjs`.** The CI config is identical to the strict local one except the three new-in-Next-16 react-hooks preview rules are disabled (19 tracked sites). Local `npm run lint` stays strict — so a clean CI run does not mean a clean local lint. Fix lint against the local config; the CI config exists only to keep the gate green on those 19 known sites.

CI deliberately does not run `next build` — see Known gaps.

### Which database you are on (dev by default)
Everything on a developer machine targets the **dev** Neon branch (`ep-old-firefly`) unless production is chosen deliberately.
- **`.env`** and **`.env.local`** both hold the dev `DATABASE_URL`/`DIRECT_URL`. `next dev`/`build`/`start` read `.env.local` first; the Prisma CLI (`prisma.config.ts` → `import "dotenv/config"`), `prisma db seed`, and `tsx -r dotenv/config` scripts read `.env`.
- **`.env.prod.local`** holds ONLY the production `DATABASE_URL`/`DIRECT_URL` (`ep-sparkling-wind`). Nothing loads it automatically — not Next.js (it only knows `.env.production.local`, which must NOT be used: `next build`/`start` would load it), not dotenv, not Prisma. All `.env*` files are gitignored (`.gitignore` `.env*`) and none has ever been committed.
- **[lib/dbGuard.ts](lib/dbGuard.ts)** `assertDbTarget(url, caller)` — fail-closed guard for tooling. Prints the target host; refuses (throws before any connection) unless the host is on the committed `DEV_DB_HOSTS` allowlist (Neon endpoint names on `*.neon.tech`, plus `localhost`/`127.0.0.1` for CI's dummy URL) or `ALLOW_PROD_DB=1` is set. Called from `prisma.config.ts` for every Prisma subcommand except offline ones (`generate`, `validate`, `format`, `version`, `init`, `help`, `debug` — so deploy builds can still `prisma generate` with the production URL), and at the top of every script/seed that touches a DB (`scripts/*.ts`, `prisma/seed-defaults.ts`, the gitignored `prisma/seed-binnu-gold-migration.ts`). **Never call it from [lib/prisma.ts](lib/prisma.ts)** — the deployed app connects to production through that client on purpose. Any new DB-touching script must call it before its first query. Tests: [tests/dbGuard.test.ts](tests/dbGuard.test.ts).
- Deploys build from git, so they have no `.env*` files; the host's own settings supply `DATABASE_URL` (on Vercel: Project → Settings → Environment Variables).

### Function region (`vercel.json`)
[vercel.json](vercel.json) pins serverless functions to **`sin1` (Singapore)** with `"regions": ["sin1"]`. The production Neon database is in `ap-southeast-1` (Singapore), and every Prisma query is a full network round trip — an `include` is a separate query, and an interactive `$transaction` costs one trip per statement plus BEGIN/COMMIT. From Vercel's default US East (`iad1`) a trip is ~210–230 ms, so a route with 4–11 sequential trips spent 1–2.5 s on distance alone; from `sin1` a trip is ~2 ms. The region is also set in the Vercel dashboard; the file is there so a re-created project or new environment cannot silently fall back to US East. **If the database ever moves, move this region with it** — keep functions in the database's region, not the users' (a request makes many DB trips and one browser trip).

### Running against production deliberately
Production is reached only by naming `.env.prod.local` AND setting `ALLOW_PROD_DB=1`. Without the flag every Prisma command and script refuses with `[db-guard] … REFUSED — <host> is not a dev database host` before connecting.

```bash
# Migrations — check first, then apply. NEVER `migrate dev` / `db push` on production.
DOTENV_CONFIG_PATH=.env.prod.local ALLOW_PROD_DB=1 npx prisma migrate status
DOTENV_CONFIG_PATH=.env.prod.local ALLOW_PROD_DB=1 npx prisma migrate deploy

# Seed the default item types
DOTENV_CONFIG_PATH=.env.prod.local ALLOW_PROD_DB=1 npx prisma db seed

# Scripts: --env-file twice — .env supplies the other keys (e.g. Razorpay),
# .env.prod.local (loaded second, so it wins) supplies the production DB URLs.
ALLOW_PROD_DB=1 npx tsx --env-file=.env --env-file=.env.prod.local scripts/reconcile-subscriptions.ts --dry-run
```
`DOTENV_CONFIG_PATH` takes a single file, which is enough for the Prisma CLI (it only needs `DATABASE_URL`). Read the host printed by `[db-guard]` before confirming anything. A pipeline that runs `migrate deploy` with the production URL must set `ALLOW_PROD_DB=1` in that environment.

### Prisma datasource gotcha
The runtime client and the CLI read their connection string from **different files**, but both currently point at `DATABASE_URL`:
- App runtime ([lib/prisma.ts](lib/prisma.ts)) connects via the Neon serverless adapter using `DATABASE_URL` (pooled).
- The Prisma CLI ([prisma.config.ts](prisma.config.ts)) reads `env("DATABASE_URL")` for `datasource.url` — **not** `DIRECT_URL`. (A prior version of this doc claimed the CLI used `DIRECT_URL`; verify against [prisma.config.ts](prisma.config.ts) — it does not.)

[prisma/schema.prisma](prisma/schema.prisma) intentionally declares `datasource db` with no inline `url`; the URL is injected by the adapter at runtime and by `prisma.config.ts` for the CLI. Don't "fix" this by adding `url = env(...)` to the schema.

**`DIRECT_URL` is currently read by nothing** — not by `prisma.config.ts`, not by the schema, not by app code (a repo-wide grep for `DIRECT_URL` returns zero hits). It has been retained in the required-env checklist below as a documented convention: migrations should run against a direct, unpooled connection, and if you point the CLI at it (by switching `prisma.config.ts` to `env("DIRECT_URL")`), it must be present. As wired today it is unused — treat it as optional-but-recommended for production migrations, not load-bearing.

### Prisma client staleness (critical)
After ANY schema change — especially enum changes or enum removals — run `npx prisma generate` AND clear the Turbopack cache (`rm -rf .next`) before restarting dev. A stale generated client combined with a cached Turbopack chunk produced a runtime `P2023 "Value 'Ring' not found in enum 'ItemType'"` error after the ItemType enum was dropped, even though the schema and DB were correct. When in doubt: generate → clear cache → restart.

### Migration tracking can lie (real incident)
`npx prisma migrate status` reported **"Database schema is up to date"** while a migration's DDL had never actually executed against the live database. The migration file existed with correct SQL, and Prisma's `_prisma_migrations` table had it recorded as applied — but the columns were genuinely **absent** from the database, producing `P2022 "column does not exist"` errors at runtime.

When `migrate status` contradicts a runtime column error, the migration-history table is not trustworthy. The ONLY reliable check is to query `information_schema` directly, bypassing Prisma entirely with the raw Neon driver. Dev by default (`.env`), guarded like every other tool:

```bash
npx tsx -r dotenv/config -e "
require('./lib/dbGuard.ts').assertDbTarget(process.env.DATABASE_URL, 'information_schema check');
import('@neondatabase/serverless').then(async ({ neon }) => {
  const sql = neon(process.env.DATABASE_URL);
  console.log(await sql\`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'your_table' ORDER BY column_name;
  \`);
});
"
```
For production, replace `npx tsx -r dotenv/config` with `ALLOW_PROD_DB=1 npx tsx --env-file=.env --env-file=.env.prod.local` (see "Running against production deliberately"). Use `require()` for the guard: inside `tsx -e`, a dynamic `import()` of a `.ts` file returns it wrapped as a CommonJS default export.

Two things that make this hard to diagnose:
- **`prisma db execute` does NOT print SELECT results** — it only reports "Script executed successfully". It cannot be used to inspect the DB.
- **Prisma's Neon adapter throws `"Failed to deserialize column of type 'name'"`** on `information_schema` queries via `$queryRaw`, even with `::text` casts. Hence the raw `neon()` driver above rather than Prisma.

**The fix** when this happens: run the migration's DDL directly via the raw driver, then `npx prisma generate` + `rm -rf .next`.

**Root cause pattern:** this codebase accumulated schema drift because `prisma db push` was used at several points instead of `prisma migrate dev`, leaving schema changes with no corresponding migration file. The migration history was regenerated once as a single clean baseline to resolve this. **Never use `prisma db push` on this project** — always `prisma migrate dev` so every schema change has a migration file.

### Enum-to-string migration gotcha
When converting an enum column to `String` (as done for `PledgeItem.itemType`), the generated migration SQL must use `ALTER COLUMN ... TYPE TEXT USING "col"::text` — NOT a drop/recreate, which destroys data. Always inspect the generated SQL before running `prisma migrate dev` on a column type change. After the type change, run a one-time data fix to convert uppercase legacy enum values to their new title-case label equivalents, keeping them consistent with the seeded `PledgeItemType` labels.

### Migration gotcha (index builds at scale)
Prisma's generated `CREATE INDEX` / `DROP INDEX` are NOT `CONCURRENTLY`, so on large existing tables they take a write-blocking lock. For `Pledge`/`Customer` at scale, run migrations in a low-traffic window or hand-edit to `CREATE INDEX CONCURRENTLY` (must run outside a transaction). At current data volumes this is instant and can be ignored.

## Middleware lives in `proxy.ts`

Next.js 16 renamed `middleware.ts` to **[proxy.ts](proxy.ts)**. This is the auth/onboarding gate (Clerk `clerkMiddleware`). Key behaviour:
- Public routes: `/`, `/sign-in`, `/sign-up`, `/forgot-password`, `/view/*` (customer portal), `/api/webhook/*`, `/api/portal-status/*`, `/api/cron/*`. (The matchers are prefix patterns — `/sign-in(.*)`, `/forgot-password(.*)`, etc.)
- `/api/webhook/*` short-circuits before any auth (webhooks verify their own signatures).
- For **API routes**, the proxy only enforces sign-in — it does NOT enforce onboarding. Each API handler re-resolves the user itself.
- For **page routes**, unonboarded users are redirected to `/onboarding`; onboarding state is read from Clerk session claims `metadata.onboardingComplete`.

## Authentication & user model

Auth is **Clerk**; the app keeps a mirrored `User` row in Postgres keyed by `clerkUserId`.
- New Clerk users are synced into the DB by the **Svix webhook** at [app/api/webhook/register/route.ts](app/api/webhook/register/route.ts) (`user.created` / `user.deleted`). This handler must **always return 200** — it swallows all errors so Clerk never retries into a failure loop. It verifies the Svix signature first and returns 200 even on an invalid signature, but BEFORE any DB mutation, so there is no state-change vuln. It also writes `dbUserId`/`role`/`onboarded` back into Clerk `publicMetadata`.
- API handlers follow a consistent pattern: `auth()` → `prisma.user.findUnique({ where: { clerkUserId } })` → resolve internal `user.id` → scope all queries by that id. Ownership of nested resources is enforced through the relation, never by trusting request IDs (see Invariant 1).
- [app/api/access/route.ts](app/api/access/route.ts) is the authority on subscription access and is the one place that will lazily `create` a DB user if one is missing.

### User model fields (beyond auth/subscription)
- `shopName`, `address`, `mobile` — used in pledge receipt letterheads and PDF generation.
- `defaultInterestRate` (`Decimal(5,2)?`), `defaultAllowCompounding` (`Boolean?`), `defaultCompoundingDuration` (`CompoundingDuration?`) — shop pledge defaults (migration `20261031102402_user_pledge_defaults`). They **only pre-fill** the new-pledge form (via `GET /api/pledge-defaults`, and only fields the owner hasn't touched); every pledge stores its own values and changing a default never touches an existing pledge. Set optionally in onboarding (invalid values are dropped with a `warning` — never a 400/throw before the Clerk write) and on the profile page's Pledge Defaults card (`PATCH /api/profile`; `""` clears). Parsing in [lib/pledgeDefaults.ts](lib/pledgeDefaults.ts), fields UI in [components/PledgeDefaultsFields.tsx](components/PledgeDefaultsFields.tsx).
- **Interest-rate rule** ([lib/interestRate.ts](lib/interestRate.ts) `checkInterestRate`): above 0, at most 100, at most 2 decimal places — one rule for the pledge form, the pledge POST, and the defaults. The pledge POST also accepts `allowCompounding` (`"true"`/`"false"`; **absent → true**, anything else → 400). The new-pledge form has an on/off switch for it; when off the duration picker hides but a duration is still sent (the column is required; the engine ignores it for simple interest). Tests: [tests/pledgeDefaults.test.ts](tests/pledgeDefaults.test.ts).
- `customerTerms` / `shopownerTerms` (`String?`) — customizable Hindi pledge terms printed on receipts. Default values live in `lib/defaultTerms.ts`; these fields store owner overrides. Written via `/api/profile`, read by the pledge receipt route and `generateReceiptPDF`.

### Production Clerk note
A fresh Clerk **production instance** generates different `clerkUserId` values than the dev instance — production DB must start clean (no dev `User` rows). Recreate any custom JWT template (exposing `publicMetadata.onboardingComplete`/`dbUserId` as session claims) in the production instance before deploying, or `proxy.ts` will redirect every user to `/onboarding` forever.

## Subscriptions (Razorpay)

The access/subscription state machine spans the frontend checkout, two API routes, the webhook, and the access gate. `User.subscriptionStatus` is one of `trial | created | active | halted | expired`. `/api/access` maps these to a frontend-safe status string and never leaks raw Prisma enums.

### The full flow (synchronous-first, webhook-backup)
1. **[app/subscription/page.tsx](app/subscription/page.tsx)** — `handleSubscribe()` POSTs to `/api/create-subscription`, then opens the Razorpay modal. On payment success, the Razorpay `handler(response)` callback POSTs the three response fields (`razorpay_payment_id`, `razorpay_subscription_id`, `razorpay_signature`) to `/api/verify-payment`. It redirects to `/dashboard` ONLY on confirmed success (and calls `router.refresh()`); on verification failure it shows an error and does NOT redirect. **The handler MUST capture and forward `response` — a handler that ignores it and just redirects leaves the user stuck at `created` forever.**
2. **[app/api/create-subscription/route.ts](app/api/create-subscription/route.ts)** — creates the Razorpay subscription, writes `subscriptionStatus = created` + `subscriptionCreatedAt = now` + `subscriptionPlan` + `razorpaySubscriptionId`. Eligibility: rejects `active`; reuses an existing `created` subscription without resetting the timestamp. **Every code path that sets `created` MUST also set `subscriptionCreatedAt` (Invariant 10).**
3. **[app/api/verify-payment/route.ts](app/api/verify-payment/route.ts)** — the PRIMARY path to access. Verifies the HMAC signature with `constantTimeEqual` (tries both `payment|subscription` and `subscription|payment` orderings), confirms the user owns the subscription, fetches the subscription server-side from Razorpay and requires `subscriptionGrantsAccess(sub)` (see below — `active`, `authenticated`, OR `completed` with `paid_count >= 1`), then writes `subscriptionStatus = active` + `subscriptionEndDate = sub.current_end` + `razorpayPaymentId`, and clears `lastGraceExpiredAt`. Returns distinct error codes or `{ success: true, status: "active" }`.
4. **[app/api/webhook/razorpay/route.ts](app/api/webhook/razorpay/route.ts)** — the BACKUP/renewal path. HMAC-verifies `x-razorpay-signature`, then switches on `event.event`. Exactly four cases are handled — everything else, **`subscription.cancelled` included**, falls through to `default:` and only logs `"Unhandled:"`, writing no status:
   - `subscription.activated` / `subscription.charged` → `active` + `subscriptionEndDate = current_end`. **Short-circuits when the user is already `active`** (`if (user.subscriptionStatus === active) break;`) — so a renewal charge on an already-active user does NOT extend `subscriptionEndDate`. Renewal-extension is currently handled by `/api/access` self-heal and `verify-payment`, not by this branch.
   - `subscription.halted` → `halted`.
   - `subscription.completed` → **branches on `subscriptionGrantsAccess(subscription)`**, it does NOT unconditionally expire. A `total_count: 1` one-time plan settles to `completed` seconds after the charge, so a paid `completed` (`paid_count >= 1`) writes `active` + `subscriptionEndDate = current_end` and lets `/api/access` downgrade to expired once that date passes. Only an unpaid `completed` (`paid_count` 0) writes `expired` + `subscriptionEndDate = now`.

   **Cannot reach localhost** — in local dev the webhook path is dead, so `verify-payment` is the only thing that grants access. In production it handles renewals.
5. **[hooks/useAccess.ts](hooks/useAccess.ts)** — client hook that polls `/api/access` with `cache: "no-store"`, refetches on mount and tab focus, preserves previous `hasAccess` on network error. **[components/SubscriptionGuard.tsx](components/SubscriptionGuard.tsx)** consumes it and handles every status string (`processing`, `payment_timeout`, `payment_required`, `trial_expired`, etc.); add a new branch when introducing a new status.

### `lib/razorpaySubscription.ts` — the paid/unpaid decision
Two tiny exported helpers, deliberately shared so the four call sites can never disagree:
- `subscriptionGrantsAccess(sub)` — true when `status` is `active` or `authenticated`, **or** `status === "completed"` with `paid_count >= 1`. That last clause is the load-bearing one: the product sells one-time access via a Razorpay Subscription with `total_count: 1`, which settles to `completed` right after collecting money and never rests at `active`. Treating `completed` as an expiry would lock out every paying customer.
- `subscriptionEndDate(sub)` — `current_end` (Unix seconds) → `Date`, or `null`.

Both take a permissive structural type so a typed SDK object and raw webhook JSON can be passed straight through. Consumed by [verify-payment](app/api/verify-payment/route.ts), the [`/api/access` self-heal](app/api/access/route.ts), the [webhook](app/api/webhook/razorpay/route.ts), and [scripts/reconcile-subscriptions.ts](scripts/reconcile-subscriptions.ts). Do not inline a status check at any of these sites.

### Access rules in `/api/access`
Grants `hasAccess: true` for: `trial` (not expired), `active` (not expired), and `created` within a **10-minute grace window** (`status: "processing"`). After the window, `created` flips to `payment_timeout` and stamps `lastGraceExpiredAt`. Anti-farming: `lastGraceExpiredAt` within 24h blocks re-grant (`payment_required`) and blocks new mint in create-subscription (`GRACE_LIMIT` 429). Cleared when subscription becomes `active`.

**Self-healing:** if `/api/access` sees `created` with a `razorpaySubscriptionId`, it fetches from Razorpay; if active, it auto-heals (writes `active` + `current_end`). A `created` row with **null `subscriptionCreatedAt`** must be treated as expired — never returned as 409.

Plans: `halfyearly` / `yearly`, mapped via `RAZORPAY_PLAN_HALF_YEARLY` / `RAZORPAY_PLAN_YEARLY`. Trials via `/api/start-trial`, single-use per account.

## Core domain logic — interest, LTV, and risk

- **[lib/interest.ts](lib/interest.ts)** — `calculateHybridInterest(principal, annualRate, startDate, endDate, allowCompounding, compoundingDuration)`. Computes duration `T` in months (≤2 days → +0, ≤15 days → +0.5, else +1; min 0.5). Compounds per cycle (`MONTHLY`/`HALFYEARLY`/`YEARLY`) with simple interest on the leftover partial cycle. Returns `{ T, totalInterest, receivableAmount }`. **Single source of truth for amount owed** — portal, release, bulk release, inventory acquisition all reuse it.
- **[lib/calculateLTV.ts](lib/calculateLTV.ts)** — `calculateLTV(...)` calls `calculateHybridInterest`, computes market value, returns `ltv` + `riskTier`. `getRiskTier(ltv)` thresholds: **≤65 SAFE, ≤75 WATCH, ≤90 AT_RISK, else UNDERWATER** (`AT_RISK` with underscore — canonical label). Guard `null` LTV at call site; return `null` for market value/ltv/riskTier when no price available.
- **[lib/customerRiskScore.ts](lib/customerRiskScore.ts)** — `computeCustomerRiskScore(input)` — composite 0–100 score per customer: LTV pressure (0–40), velocity (-10–25), time-to-underwater (0–25), concentration (0–10), age (0–5). Tiers: **≤30 SAFE, ≤50 WATCH, ≤75 AT_RISK, >75 CRITICAL** (different from per-pledge tiers — uses CRITICAL not UNDERWATER). Used by the customer reports route; `ltvThirtyDaysAgo` passed as `null` in the report path. **SOLD pledges must never be fed into this calculation** — scope inputs to `status IN ["ACTIVE", "OVERDUE"]` only.
- **[app/api/cron/evaluate-risk/route.ts](app/api/cron/evaluate-risk/route.ts)** — paginated batch job over all `ACTIVE` pledges. BATCH_SIZE ~500, per-user counts hoisted to one `groupBy`, per-pledge writes via `UPDATE … FROM (VALUES …)`, snapshot upserts with bounded concurrency. No run-wide transaction — each page is its own transaction (metrics UPDATE + alert insert + checkpoint upsert, all via `tx`). Caches `lastCalculatedLtv` (clamped 999999.99), `lastRiskTier`, `lastAmountOwed`, `lastMarketValue`, `lastEvaluatedAt` per pledge. Upserts daily `FinancialSnapshot`. Supports `?dryRun=true`. Query count: ~540k → ~13k. **Sets `maxDuration = 60` (Vercel Pro target). On Vercel Hobby (10s hard cap), the cron is killed past small pledge volumes — but now resumes from the last committed page on the next invocation (see below).**

  **Checkpoint + lock — `CronCheckpoint` row, `jobName = "evaluate-risk"`** (table `cron_checkpoints`; migration `20260913120000_cron_checkpoint`). One row serves both purposes:
  - **Checkpoint.** Each page's transaction upserts `status: "running", cursor: <last pledge id on the page>` as its third statement, so the stored cursor always names a page whose metrics AND alerts committed. On completion (after snapshots) the row is set `status: "idle", cursor: null`. A throw or platform kill leaves it `running` at the last committed cursor.
  - **Lock.** A new invocation reads the row first. `running` with `updatedAt` younger than `CHECKPOINT_STALE_MS` (5 min — bumped on every page commit, so a healthy long run never looks stale) → another run is live → returns 200 `{ skipped: true, reason: "ALREADY_RUNNING" }` and performs zero writes. Covers GET and POST alike (shared `handle`). The claim is a compare-and-set `updateMany` on `(idle OR stale-running)` / PK-guarded `create`, so two invocations that both read `idle` cannot both proceed.
  - **Resume.** `running` and stale → abandoned; the run starts at `id > cursor`. **A resumed run SKIPS the `FinancialSnapshot` write** and logs why: `accByUser` only saw the pages after the cursor, so every per-user total would be a partial sum. A missing day is a visible gap the next fresh run's upsert heals; a partial day is an invisible wrong number. Response carries `resumedFromCursor` + `snapshotsSkipped`, and `run.complete` is measured against the remaining count, not the whole book.
  - **dryRun never touches the row** — it neither holds the lock nor resumes; it always previews the whole book.
  - Paging is `where: { id: { gt: cursor } }`, not Prisma `cursor:` + `skip: 1` — the latter resolves the cursor *row*, so a pledge released/deleted between pages (a wide window on a resume) would silently drop the next real row or end the run early.
  - Consequence to know: a run that fails with a thrown error (not a kill) also leaves the row `running`, so a manual retry inside the 5-min window is skipped as "already running". Wait it out or set the row `idle` in `prisma studio`.
  - Traces (full run, crash after page 3, resume from page 4 with snapshot skip, concurrent skip, CAS race, stale resume, dryRun untouched) are in [tests/evaluateRiskCheckpoint.test.ts](tests/evaluateRiskCheckpoint.test.ts) against an in-memory Prisma fake.

### Pledge weights
`netWeightOfGold`/`netWeightOfSilver` are denormalized onto `Pledge` at create time (round-then-sum, see Invariants 2 & 3). LTV/risk code reads these aggregates directly — no `PledgeItem` join needed. Items are write-once (no edit path). A pledge can hold both gold and silver simultaneously; always sum them independently and never collapse to one dominant metal.

### Item types — DB-driven strings (enum removed)
`PledgeItem.itemType` is a plain `String` storing the human-readable label directly (e.g. `"Ring"`, `"Kamarbandh"`). The old `ItemType` Prisma enum has been **fully removed**. Do not reference `ItemType` anywhere — the grep result for it must be zero.

Valid types live in the `PledgeItemType` table (`pledge_item_types`):
- **System defaults** (`isDefault: true`, `userId: null`) — 10 rows seeded by `prisma/seed-defaults.ts`: Ring, Necklace, Bangles, Chain, Earrings, Bracelet, Anklet, Pendant, Bangle Set, Other. Shared across all users, not deletable via API.
- **Custom types** (`isDefault: false`, `userId` set) — user-created, private, deletable.

API: `GET /api/item-types` returns `{ defaults, custom }`; `POST /api/item-types` creates a custom type (50-char max, case-insensitive duplicate check against both defaults and user's own); `DELETE /api/item-types/[id]` is ownership-checked, blocks default deletion. The pledge-create API validates the submitted label against `PledgeItemType` (`isDefault: true OR userId === user.id`) — does not accept arbitrary strings. **`PledgeItem.itemType` stores the label string, NOT a FK** — deleting a custom type never corrupts existing pledges. Display renders the string directly (no conversion wrapper). Search uses `{ itemType: { contains, mode: "insensitive" } }`. Profile page manages custom types. Pledge-create form and inventory direct-purchase page both use a grouped dropdown (Standard / Custom) fed from `GET /api/item-types`.

### Pledge lifecycle and status
`Pledge.status` is one of `ACTIVE | RELEASED | OVERDUE | SOLD` (the Prisma `PledgeStatus` enum has all four — do not assume a 3-value enum):
- **ACTIVE** — customer has the loan, item in shop.
- **RELEASED** — customer paid back, item returned. Terminal.
- **OVERDUE** — an open loan past its expected term. **Nothing in the codebase ever writes this status** — a repo-wide grep finds only read filters, UI badge maps, and the `filterBy=OVERDUE` search parameter. It is declared, read everywhere, and set nowhere (see Known gaps). The handling below is therefore defensive, and correct to keep: it is an **open, non-terminal** status, so like ACTIVE, an OVERDUE pledge can still be released (single + bulk) OR sold to inventory. Every code path that accepts ACTIVE for a closure/transition MUST also accept OVERDUE (`status: { in: ["ACTIVE", "OVERDUE"] }`), and the customer-page bulk-selection checkboxes enable both. Treat ACTIVE-only guards on a closure path as a bug.
- **SOLD** — item acquired by the shop via the "Add to Inventory" flow (customer sold it OR owner forfeited). Terminal. SOLD pledges must never inflate at-risk/overdue metrics or the customer risk score. Display as "Sold to Shop" badge on the customer page.

### Per-customer financial summary
[app/api/customers/[customerId]/financial-summary/route.ts](app/api/customers/[customerId]/financial-summary/route.ts) — **SOLD pledges are excluded everywhere on this page**: the root DB query uses `status: { not: "SOLD" }` so SOLD pledges never enter the processing pipeline; active-set filters use `status === "ACTIVE" || status === "OVERDUE"` (positive match, not negation); the customer risk score is computed from ACTIVE/OVERDUE pledges only. The lifetime interest earned calculation reads `PledgeAudit` with `action: "RELEASED"` — this already correctly excludes SOLD audit rows (which have `action: "SOLD"`) and must not be changed. Any new filter added to this route must use a positive allowlist, never a negation like `status !== "RELEASED"`, since that pattern silently includes new terminal statuses.

### Pledge release & audit trail
Releasing a pledge (PATCH on the pledge route) is the most safety-critical write: finalizes interest, snapshots metal price/market-value/LTV into a `PledgeAudit` row, guards against double-release via `updateMany({ where: { status: { in: ["ACTIVE", "OVERDUE"] } } })` inside a transaction (throws `ALREADY_RELEASED` → 409 if already flipped). Accepts both ACTIVE and OVERDUE pledges. Body reads only `{ releaseDate, allowCompounding, compoundingDuration }` — cannot edit items/weights. `CALCULATION_VERSION = 1` stamped on every audit row. Single-release page exposes a compounding toggle and renders `Transaction` history. **For already-terminal pledges (RELEASED or SOLD), the release page shows a closed-state summary card instead of the action form — never show a live form for a closed pledge.**

RELEASED card: green CheckCircle, release date, receivable amount, "Back to Customer."
SOLD card: amber Archive, closure date, acquisition cost, derived cash paid to customer (`max(salePrice - receivableAmount, 0)`), loss note if salePrice < receivableAmount, "View in Inventory →" link.

### Bulk pledge release
Two POST routes under `app/api/customers/[customerId]/pledges/bulk-release/`. Additive — single-release is unchanged.
- **Preflight** — read-only: body shape → ownership → status all ACTIVE-or-OVERDUE → release date after latest `pledgeDate` → metal prices (once). Returns per-pledge previews using stored compounding defaults.
- **Execute** — re-runs all four checks (defense-in-depth), then all-or-nothing `prisma.$transaction({ timeout: 30000 })`. Per pledge: `updateMany` double-release guard (`status: { in: ["ACTIVE", "OVERDUE"] }`) → `PledgeAudit` creation (field-for-field match with single-release) → per-pledge compounding override sanitized against `VALID_COMPOUNDING`. ACTIVE and OVERDUE accept-lists appear in **four spots** (preflight filter, execute preflight filter, in-txn per-pledge re-check, in-txn `updateMany` guard) — change them together or the status handling diverges.

Confirm UI (`release-bulk/page.tsx`): stateless on refresh (ids from `?ids=` query string). Preflight on mount + debounced date change. Per-pledge compounding toggles compute locally. Binary success/failure. Requires `<Suspense>` wrapper for `useSearchParams`. Per-row and select-all checkboxes enabled for ACTIVE **and** OVERDUE (`activePledges` helper: `status === "ACTIVE" || status === "OVERDUE"`).

### Pledge delete safety
Hard delete. Real DELETE endpoint: `/api/customers/[customerId]/pledges/[pledgeId]` — there is no `/api/pledges/[pledgeId]` DELETE. The guard chain runs in this order, and the ordering matters:

1. `auth()` → user resolution → `findFirst` scoped `{ id, customerId, customer: { userId: user.id } }` → 404.
2. `status === "RELEASED"` → 400.
3. `status === "SOLD"` → 400.
4. **Audit guard — unconditional.** `pledgeAudit.count({ where: { pledgeId } })` > 0 → 400 `AUDIT_RECORDS_EXIST` (with `auditCount`). This is **deliberately NOT behind `confirmDelete`**: an audit row is the permanent financial record of a release or sale, not a user-overridable acknowledgement.
5. `transaction.count` > 0 → 409 `PENDING_TRANSACTIONS` (with count), **unless** `?confirmDelete=true`.

`confirmDelete` gates step 5 and nothing else — it cannot bypass the status blocks or the audit guard. Backstop: `PledgeAudit.pledge` is `onDelete: Restrict` at the DB level (migration `20260825190943_pledge_audit_restrict_on_delete`), so even a code path that skipped step 4 would get an FK failure rather than silently destroying the record. Step 4 exists to turn that into a clean, typed error. `PledgeItem` and `Transaction` still cascade-delete with the pledge.

## Inventory module

An `InventoryItem` represents a physical item owned by the shop. Schema in `inventory_items` table.

### Entry paths
- **`PLEDGE_SALE`** — active/overdue pledge → "Add to Inventory" flow. `sourcePledgeId` links back to the pledge. One pledge maps to at most one inventory item.
- **`DIRECT_PURCHASE`** — owner bought an item directly, no pledge. `sourcePledgeId` null, `amountOwedAt` null.

### Exit path
- **`status: SOLD`** — item sold to a buyer via the sell flow. `soldPrice`, `soldAt`, optional `buyerName`/`buyerMobile`/`saleNotes`.

### InventoryItem weight model
Mirrors the pledge system — three separate weight fields, not one combined value:
- `grossWeight` — physical weight of the item as weighed (including alloys).
- `netWeightOfGold` — pure gold equivalent: `round(grossWeight × purity/100, 3dp)` for GOLD items, 0 otherwise.
- `netWeightOfSilver` — pure silver equivalent: `round(grossWeight × purity/100, 3dp)` for SILVER items, 0 otherwise.
- `purity` (`Decimal?`) — item purity as a percentage (e.g. 91.67 for 22K gold). Null for OTHER metal or pledge-sourced items with multiple constituent purities.

For **direct purchases**: net weights derived server-side at creation (Invariant 3) — never trusted from the client. GOLD/SILVER require purity; OTHER sets both net weights to 0. The buy form shows a live-computed net weight display (convenience only, server re-derives on submit).

For **pledge-sourced items**: `netWeightOfGold` and `netWeightOfSilver` copied from the pledge's aggregate fields (exact, covering all items in the pledge). `grossWeight` summed from `pledge.items[].grossWeight` (loaded via the existing items select — no new query). `purity` from `pledge.items[0].purity` (representative for display; net weights are the financially meaningful values). This means a mixed gold+silver pledge correctly populates both net-weight fields on the InventoryItem.

**Market value uses net weights only** — `netWeightOfGold × goldRate + netWeightOfSilver × silverRate`. Gross weight and purity are display fields.

### "Add to Inventory" flow (Invariants 11 + 12)
`POST /api/customers/[customerId]/pledges/[pledgeId]/sell` — body `{ buyPrice, notes, saleDate }`. Single `prisma.$transaction({ timeout: 30000 })`, all-or-nothing:
1. `updateMany({ where: { status: { in: ["ACTIVE", "OVERDUE"] } } })` double-status guard (`count === 0` → 409 `NOT_ACTIVE`) → `Pledge.status = SOLD`.
2. `PledgeAudit` with `action: "SOLD"` — mirrors RELEASED audit field-for-field (Invariant 12).
3. `InventoryItem` created with the weight fields as described above, `acquiredCost = buyPrice`, `amountOwedAt = calculateHybridInterest(...).receivableAmount` at `saleDate` (Invariant 11), `acquiredMetalRate` snapshotted from current `MetalPrice`.

### Acquisition cost model (critical — do not revert)
The owner inputs the **Acquisition Cost / Item Value** — the shop's cost basis for the item, independent of the loan. The cash actually handed to the customer is **derived, never typed**:

  `cashToCustomer = max(acquisitionCost - amountOwed, 0)`

If `acquisitionCost ≤ amountOwed`: cash = ₹0, and the shop absorbs `(amountOwed - acquisitionCost)` as an uncovered loss on this loan. This replaces the old "forfeiture" special case — there is no separate forfeiture mode. `buyPrice = 0` is simply the extreme case where the owner assigns the item zero value.

The sell page shows a three-line breakdown: Amount Owed / Acquisition Cost / Cash to Pay Customer (olive, bold, large when > 0). An orange loss note appears when `acquisitionCost < amountOwed`. The old `isForfeiture` flag and yellow "Forfeiture" badge have been removed.

**`acquiredCost` stores the acquisition cost (cost basis), NOT the cash paid.** Net position (`acquiredCost - amountOwedAt`) and sale profit (`soldPrice - acquiredCost`) are display-time derivations, never stored (Invariant 11).

**For already-terminal pledges (SOLD or RELEASED), the sell page shows a closed-state summary card instead of the action form**, showing the acquisition cost, derived cash paid, and a "View in Inventory →" link if an InventoryItem exists.

### Bulk forfeit (LTV page)
Many open pledges (ACTIVE or OVERDUE, any customers of the shop) moved to inventory in ONE all-or-nothing request — the single "Add to Inventory" sale, repeated. Both paths share the sale core [lib/pledgeSale.ts](lib/pledgeSale.ts) (`buildPledgeSale` → `writePledgeSale`), so audit, inventory row and cash entry are identical to single sell (Invariants 11–13).
- **Routes:** `POST /api/ltv/forfeit/preflight` (read-only previews + totals) and `POST /api/ltv/forfeit` (execute). Body `{ items: [{ pledgeId, buyPrice? }] }`, 1–`MAX_FORFEIT_BATCH` (100), unique ids, zod-parsed (`forfeitBodySchema`, 400 `VALIDATION`). Checks in order, shared via `evaluateForfeit` ([lib/pledgeForfeit.ts](lib/pledgeForfeit.ts)): 409 `NOT_OWNED` → `NOT_OPEN` → `FUTURE_PLEDGE_DATE` → `BUY_PRICE_ABOVE_OWED` (with `owed`), each listing `offendingIds`.
- **Price:** buyPrice omitted = amount owed at execute time; otherwise 0 ≤ buyPrice ≤ owed, ≤ 2 dp. `acquiredCost = buyPrice`, `amountOwedAt = owed`, one ₹0 `PLEDGE_SOLD` cash entry per pledge. Forfeit date = server now.
- **Execute:** one `$transaction` (30 s): `SELECT … FOR UPDATE` on the pledges in `id COLLATE "C"` order → reload pledges + prices inside the txn → re-run every check → `writePledgeSale` per pledge (a lost race → 409 `NOT_OPEN`) → one `recordCashEntries` last (lock order pledge → day). Alerts and `last*` risk columns are not touched.
- **UI** ([app/(UserDetails)/ltv/page.tsx](app/(UserDetails)/ltv/page.tsx) + [components/ltv/ForfeitReviewSheet.tsx](components/ltv/ForfeitReviewSheet.tsx)): multi-select tier chips (none = all tiers; opens on Underwater; Unknown = no price), checkbox column (cards below `lg:`), "Select all shown" (above 100 → the 100 highest-LTV rows, with a note), `StickyActions stickyOnDesktop` bar, review Sheet (full screen on mobile) with per-row editable price, "Reset to owed", live totals (Total cost "—" while a row is invalid). Unedited rows send no `buyPrice`. Success → toast linking `/inventory?sourceType=PLEDGE_SALE` + refetch; a 409 names the pledges and keeps the edits. Client rules in client-safe [lib/forfeitReview.ts](lib/forfeitReview.ts).
- **Tests:** [tests/pledgeSale.test.ts](tests/pledgeSale.test.ts), [tests/forfeitReview.test.ts](tests/forfeitReview.test.ts) (unit); [tests/pledgeForfeit.db.test.ts](tests/pledgeForfeit.db.test.ts) (dev DB, in `npm run test:db`).

### Inventory APIs
- `GET /api/inventory` — filtered list (`status`, `sourceType`, `metalType` filters), `orderBy acquiredAt desc`. Returns `{ items, summary }` (summary: in-stock count + value, sold count + revenue). Scoped by `ownerId: user.id`.
- `POST /api/inventory` — direct purchase. Required body fields: description, itemType (validated against `PledgeItemType`), metalType (GOLD/SILVER/OTHER, case-insensitive, stored title-case), grossWeight (> 0), acquiredCost (≥ 0), acquiredAt, sellerName (required). Optional: purity (required for GOLD/SILVER, 0 < p ≤ 100), sellerIdNum, notes, photoUrl. Server derives `netWeightOfGold`/`netWeightOfSilver` from grossWeight + purity + metalType (Invariant 3). Snapshots `acquiredMetalRate` from current `MetalPrice` for GOLD/SILVER. Creates `DIRECT_PURCHASE` item, `status: IN_STOCK`.
- `GET /api/inventory/[id]` — single item, ownership-checked via `ownerId`.
- `GET /api/inventory/[id]/receipt` — JSON `{ item, shop }` by default; `?format=pdf` streams `generateInventoryPurchasePDF`. Ownership enforced via `ownerId`.
- `POST /api/inventory/[id]/sell` — body: soldPrice (> 0), soldAt, buyerName?, buyerMobile?, saleNotes?. Atomic: `updateMany({ where: { id, ownerId, status: "IN_STOCK" }, … })` with `count === 0` → 409 `ALREADY_SOLD`. The `findFirst` ownership read remains as a 404 fast-path only.
- ~~`GET /api/inventory/analytics`~~ — **removed** (`d94704e`). Its only consumer was the dashboard, which stopped calling it in `9b4d564`. Live inventory totals now come from the `summary` block of `GET /api/inventory`.

### Inventory page (`app/(UserDetails)/inventory/page.tsx`)
Client component. Page header (title, subtitle, `MetalRateStrip variant="full"`, "Add Item" CTA), then a summary strip of 4 KPI cards: In Stock count, Total Acquired Value, Sold count, Total Sold Revenue.

**There is no "Portfolio Metals" section on this page.** A prior version of this doc described such a section (net gold/silver weight, unrealized P&L, sold sub-section, rate footnote) — no such component exists. What does exist:
- `MetalRateStrip variant="full"` renders in this page's header.
- `MetalPortfolio` is a **dashboard** component ([app/(UserDetails)/dashboard/page.tsx](app/(UserDetails)/dashboard/page.tsx)), fed by `dashboard.portfolio` from the dashboard route — not by inventory analytics.
- The dashboard shows no inventory figures. It used to read `/api/inventory/analytics` for an Inventory Value / Items in Stock pair; those tiles were removed in `9b4d564` and the route, left with zero consumers, was deleted in `d94704e`.

The KPI cards are fed by the `summary` block of `GET /api/inventory`, which reports counts and rupee totals only — no market value.

Filter pills: status / source / metal. Sort dropdown. Table columns: Photo | Item | Type | Metal+Purity | Weight (gross + net subtitle) | Acquired date | Cost | Status. Row action: "Sell" button for IN_STOCK items (Sell modal). "Add Item" navigates to `/inventory/buy`.

### Purchase receipt (`app/(UserDetails)/inventory/[id]/receipt/page.tsx`)
Client page showing on-screen receipt after a direct purchase. Fetches from `GET /api/inventory/[id]/receipt`. "Download PDF" triggers `?format=pdf` → `generateInventoryPurchasePDF` (olive header `#565C3F`, A4 portrait, shop letterhead, item details including gross weight + net weight, metal rate at acquisition, seller info, two signature lines, short reference ID from last 8 chars of item id).

### MetalRateStrip (`components/inventory/MetalRateStrip.tsx`)
Client component. `variant: "full"` — inline row with TrendingUp icon, "Gold ₹X/g · Silver ₹Y/g · Updated N min ago." `variant: "compact"` — two stacked lines at text-[11px] for the sidebar. Fetches `/api/market-rates` on mount. Graceful loading/error/null-rate states. Used in three places: sidebar shell [components/layout/AppShell.tsx](components/layout/AppShell.tsx) (compact), the buy-item page (full), and the inventory list page header (full).

## Cash book

Daily cash register per shop: `/cash-book?date=YYYY-MM-DD` (day page) and the dashboard "Today's cash" card ([components/dashboard/TodayCashCard.tsx](components/dashboard/TodayCashCard.tsx)). Logic in [lib/cashBook.ts](lib/cashBook.ts) (server, raw SQL) and [lib/cashBookShared.ts](lib/cashBookShared.ts) (client-safe parsers, labels, drawer arithmetic). Migrations `20261031210006_cash_book`, `20261031210240_cash_book_checks`, `20261102063026_cash_day_drop_carried_opening` (drops the stored carried opening — **apply only after the code that stops writing it is live**; the older code inserts that column on every money action).

**Tables.**
- `CashDay` (`cash_days`) — one row per `(userId, date)`, `date` is `@db.Date` (an IST calendar day). `openingOverride` (owner's edit, kept apart from the carried value so the page can show "edited" and the difference), `countedCash` + `countedAt` (optional drawer count, repeatable until midnight). Rows are created lazily by the first write of the day.
- `CashEntry` (`cash_entries`) — `direction` IN/OUT, `amount` + `originalAmount` (`Decimal(12,2)`, CHECK ≥ 0), `mode` CASH/UPI/BANK (default CASH; **only CASH counts toward the drawer**, UPI/BANK are totalled separately), `kind` (`PLEDGE_CREATED` out, `PLEDGE_RELEASED` in, `PLEDGE_SOLD` out = `max(buyPrice − owed, 0)` — a ₹0 entry reads "Debt settled, no cash", `INVENTORY_BOUGHT` out, `INVENTORY_SOLD` in, `REPAYMENT` in, `TOPUP` out, `REVERSAL`, `MANUAL`), `partyName` (copied at write time, so it survives deletes), `eventDate` (backdated action, shown "dated 31 Oct"), `note`, `editedAt`. Links `customerId`/`pledgeId`/`inventoryItemId`/`transactionId`/`reversesEntryId` are all `onDelete: SetNull` — entries outlive what they point at. `User` cascades.

**"Today" is decided in SQL, in IST.** Every write computes the day from `now() AT TIME ZONE 'Asia/Kolkata'` inside the same statement that upserts-and-locks today's `cash_days` row (`ON CONFLICT DO UPDATE` = row lock). `now()` is the transaction start, so the entry's day and the locked day always agree, even across midnight. Never compute the day in JS or accept it from the client. Writes from the cash-book page send the date they were looking at (`expectDay`); if it is no longer today the statement matches zero rows → `DAY_CLOSED` → 409, and the page reloads.

**The carried opening is worked out on read, never stored** (`carriedOpeningSql`; the JSON still calls it `carriedOpening`). It is the previous day's counted cash if counted, else its expected closing: anchored at the latest earlier day with a count or an owner-set opening, plus the CASH net of the days after it (and of the anchor's own day when it was not counted); NULL when no opening was ever set. Past days can't change, so the value is stable — and an entry that a transaction begun before midnight commits late onto the previous day is still carried, which a value frozen at the day's first write would miss. Don't reintroduce a stored copy.

**Past days are read-only.** A day is closed when its date is before today (IST) — derived, no cron, no close button. No edit, delete, mode toggle, opening edit or count on a past day; the GET still serves it for browsing.

**One entry per action, same transaction** (Invariant 13). Lock order is always pledge → day (pledge delete takes `FOR UPDATE` on the pledge; transactions POST takes `FOR SHARE`) so paths can't deadlock. Bulk release locks its pledges sorted by id, so two overlapping bulk releases lock in the same order (the later one waits, then gets 409) instead of deadlocking. Bulk release writes all its entries in one statement at the end of its transaction — all or nothing. Server derives userId, date, kind, direction and amount for automatic entries; the client never supplies them.

**Editing.**
- Automatic entries: amount, mode and note editable until midnight; direction and kind fixed; **never deletable** (`NOT_DELETABLE` 409). An edited amount stays > 0 — only `PLEDGE_SOLD` may be ₹0 ("debt settled, no cash"). `originalAmount` is kept and the row shows "edited · was ₹X". A reversed entry can't be edited (`ENTRY_REVERSED`); a REVERSAL's amount **and mode** are fixed (they mirror the entry it cancels) — only its note changes. Route and SQL `WHERE` both enforce these.
- Manual entries: add / edit / delete until midnight. Amount > 0, ≤ 2 dp, ≤ ₹10,00,00,000; direction IN/OUT; mode CASH/UPI/BANK; note ≤ 500 chars.
- Every edit/delete/toggle is one guarded statement that locks the day row and re-checks "today", ownership and kind in its `WHERE`.

**Reversals on pledge delete.** Deleting a pledge (only allowed while open, see Pledge delete safety) writes a `REVERSAL` entry on today's page for each of its live entries (loan, repayments, top-ups), in the same transaction as the delete. The originals stay on their own day, marked "reversed"; their `pledgeId` goes null via SetNull but `partyName` keeps the name. The originals are found through the unique indexes — `(pledgeId, kind)` and, via the pledge's transactions, `transactionId` — never by scanning the shop's entries (`reversePledgeEntriesSql`; an EXPLAIN test in the dev-DB suite guards it).

**Known gap — release / sale amount ignores earlier part-payments.** The `PLEDGE_RELEASED` entry is the full receivable and `PLEDGE_SOLD` is `max(cost − owed, 0)` with `owed` the full receivable; repayments already recorded as `REPAYMENT` IN are not subtracted, so the expected drawer is overstated by them until the owner edits the entry. Deliberately left for the partial-payments work, which must apply Transactions to the amount owed.

**No backfill before go-live.** Pledges, releases and sales before the migration have no cash entries, and imported ledger data (`seed-binnu-gold-migration.ts`, `scripts/backfill-released-audits.ts`) deliberately writes none — the cash book starts empty on the day it ships. Don't add a backfill: the historical drawer was never counted, so any reconstructed figure would be invented.

**APIs** (standard auth pattern, Invariants 1 & 4): `GET /api/cash-book?date=` (summary + entries, 2 queries), `GET /api/cash-book/summary` (today, 1 query — the card), `PATCH /api/cash-book/day` (`openingCash` / `countedCash`), `POST /api/cash-book/entries` (manual), `PATCH/DELETE /api/cash-book/entries/[id]`. Logs carry only error codes (`errorTag`), never names or amounts.

**Tests.** [tests/cashBook.test.ts](tests/cashBook.test.ts) — pure parsing/arithmetic, runs in `npm test` and CI. [tests/cashBook.db.test.ts](tests/cashBook.db.test.ts) — end to end against the **dev** DB (real routes, real SQL; only Clerk mocked): every action's entry, rollback, bulk all-or-nothing, past-day 409, midnight boundary, concurrent writes, edit/delete rules, reversals, carry-over, tenant isolation. Skipped unless `CASHBOOK_DB_TESTS=1`; run it with:
```bash
npm run test:db   # = CASHBOOK_DB_TESTS=1 vitest run tests/cashBook.db.test.ts tests/pledgeForfeit.db.test.ts
```
It loads `.env` and calls `assertDbTarget` (refuses non-dev hosts — never run it with `ALLOW_PROD_DB=1`). All rows hang off throwaway `cbtest_` users and are deleted at the end. Route fakes in other tests (`inventorySell`, `pledgeDefaults`) need a pass-through `$transaction` and a mocked `recordCashEntries`.

## Tasks module

Full CRUD task manager for the shop owner. Model: `Task` (`id`, `userId`, `title`, `isDone`, `dueDate?`, `createdAt`, `updatedAt`) — cascades from `User`. Routes: `GET/POST /api/tasks`, `PATCH/DELETE /api/tasks/[taskId]`. Page: `app/(UserDetails)/tasks/page.tsx`. Standard auth pattern (Invariants 1 & 4). No cross-user data. Tasks are private to each shop owner.

## Quick actions (Add Pledge / Release Pledge)

Reach the existing create/release screens from anywhere without the customer page. **Navigation only — no release or create logic lives here.**
- **Entry points:** dashboard greeting buttons, and the mobile "+" (`aria-label="Quick actions"`) → Quick actions sheet. Both open the same picker via `QuickActionsProvider` / `useQuickActions()` ([components/layout/QuickActions.tsx](components/layout/QuickActions.tsx)), provided by AppShell. Focus returns to the element that started the flow.
- **Picker** ([components/layout/CustomerPickerSheet.tsx](components/layout/CustomerPickerSheet.tsx), `Sheet size="picker"`): before typing `GET /api/customers/recent[?openOnly=1]` (8 most recently active — `MAX(GREATEST(pledge.createdAt, updatedAt))`, ties by name then id; one parameterized SQL aggregate, no index needed); typing `GET /api/customers/search?q=…&take=20[&filterBy=OPEN]`. Search gained `filterBy=OPEN` (ACTIVE + OVERDUE), `mobile` and `openPledgeCount` per row, and an explicit `take` is now applied to the DB query (callers without `take`, and the in-memory item sorts, keep the 5000 bound).
- **Add:** routes to `/customers/[id]/pledges/add?from=quick`.
- **Release:** step 2 in the same sheet lists `GET /api/customers/[id]/open-pledges` (ACTIVE + OVERDUE, oldest first, `dueToday` from `calculateHybridInterest` with each pledge's stored settings); 1 selected → single-release page, several → `release-bulk?ids=…`, both with `?from=quick`.
- **`?from=quick` contract:** on success the new-pledge panel offers "Back to dashboard" first, and single/bulk release go straight to `/dashboard`; each queues a one-shot toast ([components/ui/Toast.tsx](components/ui/Toast.tsx), `queueToast` → sessionStorage → `consumeQueuedToast()` on dashboard mount). **Without `?from=quick` every page behaves as before.**
- The single-release page's `canRelease` now accepts OVERDUE (`isOpenPledgeStatus`), matching its PATCH route.
- Tests: [tests/quickActions.test.ts](tests/quickActions.test.ts).

## Customer features

### `Customer.isPinned` (Boolean, default false)
Pin/unpin a customer to the top of the customer list. Route: `PATCH /api/customers/[customerId]/pin`. Ownership-checked via `userId`. The customer list page sorts pinned customers first.

## Metal price pipeline

- **[lib/fetchPrices.ts](lib/fetchPrices.ts)** — `fetchMetalPricesUsd()` pulls gold (`GC=F`) and silver (`SI=F`) USD/oz from Yahoo Finance (no key, 5s abort timeout, parallel). `fetchUsdToInr()` pulls USD→INR from Alpha Vantage (`ALPHA_VANTAGE_API_KEY` required).
- **[lib/getOrUpdateUsdToInr.ts](lib/getOrUpdateUsdToInr.ts)** — caches USD/INR in `ExchangeRate` with 23h TTL (Alpha Vantage free tier ~1 call/day), with re-check race guard.
- **[lib/storePrices.ts](lib/storePrices.ts)** — converts USD/oz → INR/gram (`÷31.1035` then `+15% import duty`), skips if last `MetalPrice` row is <1h50m old, falls back to last cached exchange rate on Alpha Vantage failure. All LTV reads: `metalPrice.findFirst({ where: { metal }, orderBy: { createdAt: "desc" } })` backed by `(metal, createdAt desc)` index.

After first production deploy, manually trigger `update-prices` once to seed `MetalPrice`/`ExchangeRate` so LTV doesn't show blank for the first hour:
```bash
curl -X GET https://yourdomain.com/api/cron/update-prices \
  -H "Authorization: Bearer YOUR_PRODUCTION_CRON_SECRET"
```

### Cron endpoints (auth differs — easy to get wrong)
Both use `CRON_SECRET`, fail closed on missing/empty, compare constant-time:
- `GET /api/cron/update-prices` — `Authorization: Bearer <CRON_SECRET>`
- `POST /api/cron/evaluate-risk` — `x-cron-secret: <CRON_SECRET>`

On a VPS, drive crons via crontab:
```
0 */2 * * * curl -s GET http://localhost:3000/api/cron/update-prices -H "Authorization: Bearer <SECRET>"
30 20 * * * curl -s -X POST http://localhost:3000/api/cron/evaluate-risk -H "x-cron-secret: <SECRET>"
```

## Reports module

[app/reports/page.tsx](app/reports/page.tsx) — three tabs: **Customer Report**, **Active Pledges**, **Released Pledges**. Shared date-range filter (From/To + quick-select). Stats strip pledge counts from `GET /api/reports/summary` (`pledgeStripCounts` — one `groupBy`, no rows loaded). Each tab re-fetches debounced 300ms on date changes, with an `AbortController` per request so a superseded response is dropped. `TOO_MANY_RECORDS` (>5000 rows) surfaced inline. Each tab has **Export to Excel** / **Export to PDF** buttons (see Report export below).

All report routes: standard auth pattern. Dates as `YYYY-MM-DD`, interpreted as IST day boundaries via `istBoundary` helper (`+05:30` offset).

- **[app/api/reports/customers/route.ts](app/api/reports/customers/route.ts)** — non-deleted customers, ACTIVE/OVERDUE pledges only for counts/totals (SOLD and RELEASED excluded), live `calculateHybridInterest`, live metal prices (fetched once, falls back to `lastMarketValue`), `computeCustomerRiskScore` per customer.

- **[app/api/reports/pledges/route.ts](app/api/reports/pledges/route.ts)** — two modes (`status` is required; anything else is 400):
  - **`active`** — filter by `pledgeDate`, 5000-row cap, live LTV/interest via `calculateLTV`. Returns `{ rows, totals }`.
  - **`released`** — filter by `releaseDate`, 5000-row cap. Reads finalized values from `PledgeAudit` where `action: "RELEASED"` (falls back to Pledge row for legacy). SOLD pledges not surfaced here.

Both tab routes are thin wrappers over **[lib/reports/reportQueries.ts](lib/reports/reportQueries.ts)** — the ONLY place the report filters, rows and totals are built. Change a filter there, never inline in a route, or the export stops matching the screen.

### Report export
`GET /api/reports/export?tab=active|released|customers&format=xlsx|pdf&<same filters as the tab>` ([route](app/api/reports/export/route.ts)) — standard auth pattern, calls the same `reportQueries` functions as the tabs, renders via [lib/reports/reportExport.ts](lib/reports/reportExport.ts). The page sends the filters of the data currently on screen (`appliedQuery`), and disables export while the table is loading or behind its inputs.
- **xlsx** (exceljs): no row cap — exports past the tab's 5,000 `TOO_MANY_RECORDS` limit. Info block, frozen header, real dates/numbers, totals row.
- **pdf**: refused above `PDF_ROW_LIMIT` (1,000) with 400 `PDF_ROW_LIMIT` + a user-facing `message`, checked by `count` before rows load.
- The Customer tab shows no totals; its export adds a totals row (customers, pledges, loan). Receivable totals use `?? loanAmount`, same as the tab.
- **Active Pledges risk-tier filter** (`tiers=SAFE,WATCH,AT_RISK,UNDERWATER,UNKNOWN`, multi-select, none = all; unknown values ignored). Tier = `getRiskTier(ltv)` on the row's existing LTV, **`UNKNOWN` when LTV is null** (no price / nothing to value) — never SAFE. Applied in `getActivePledgeReport` after LTV, so tab, totals, chip counts (`tierCounts`, pre-filter) and both exports agree. Labels/parsing in client-safe [lib/reports/riskTierFilter.ts](lib/reports/riskTierFilter.ts). The tab's 5,000 cap is on the UNFILTERED count (every row must be priced before filtering); the PDF 1,000 limit is on the FILTERED count. Tab + tiers persist in the page URL (`?tab=active&tiers=…`).
- **Active Pledges column picker** (Active tab only — Released and Customers have none). "Columns" button beside Export opens a Sheet of checkboxes; show/hide only, fixed order, applies live (Done just closes), "Reset to all columns". **Customer, Date and Pledge are locked on.** One definition — keys, headers, locked set — in client-safe [lib/reports/activeColumns.ts](lib/reports/activeColumns.ts), read by the page, the export route and `activePledgesTable` (whose headers come from it). The choice applies to screen, xlsx and PDF alike: a hidden summed column also hides its total in the screen strip, the PDF summary strip and the totals row; the remaining totals are unchanged (still over every row).
  - **Stored per device only**: `localStorage` key `reports.active.hiddenColumns:<clerk user id>`, a JSON array of HIDDEN keys (so a column added later shows by default). Read via `useSyncExternalStore` in [hooks/useActiveReportColumns.ts](hooks/useActiveReportColumns.ts) (server snapshot = all columns, so no hydration mismatch); every read/write in try/catch, with an in-memory copy so a blocked/full storage still applies live. Missing/corrupt/unknown/locked entries → all columns. Never stored on the server.
  - **`columns` export param** (`columns=key,key,…`): **absent = all columns**; **empty (`columns=`) = locked columns only**; locked columns are always added server-side; order and duplicates ignored; **any unknown key → 400 `INVALID_COLUMNS`** (zod, against the allowlist); **`columns` on any other tab → 400 `COLUMNS_NOT_SUPPORTED`**, even when empty. Both checked before any report query (after the auth user lookup). The page sends it only when something is hidden.
  - xlsx and PDF both go through **`pickColumns(table, visibleKeys)`** in [reportExport.ts](lib/reports/reportExport.ts) — it filters columns, cells, totals and summary boxes by key and builds `hiddenColumns` from the same hidden list. When any column is hidden the xlsx info block and the PDF header add **"Hidden columns: <headers, in column order>"**; no line when all are shown. PDF stays A4 landscape; widths are relative weights rescaled to the page, cells clip with a grapheme-safe ellipsis.
- Tests: [tests/reportExport.test.ts](tests/reportExport.test.ts) asserts export rows/totals equal the tab's for the same filters, including tier filters and column subsets (locked can't be dropped, unknown/other-tab → 400, totals follow visible columns, the hidden-columns line in both formats). [tests/activeColumns.test.ts](tests/activeColumns.test.ts) covers the stored-value and param parsers. There are no React component tests: "export matches screen" is proven through the shared column definition and the tab's JSON rows, not the rendered page.

NOTE: A future inventory/sales report should query `action: "SOLD"` audits + `InventoryItem` rows. Not yet built.

### PDF generation ([lib/generatePDF.ts](lib/generatePDF.ts))

| Function | Layout | Color | Notes |
|---|---|---|---|
| `generateReceiptPDF` | A4 landscape, dual-copy | Black/white | Hindi terms via NotoSansDevanagari font; shop + customer copies with dashed divider |
| `generateReportPDF` | A4 landscape | Olive `#565C3F` | Reports export: shop letterhead, summary strip, table with header repeated per page, "Page X of Y". Body text drawn in script runs — Noto Sans Devanagari **Regular has no Latin letters**, so Devanagari + ₹ use it and everything else uses Helvetica; bold uses the Condensed Bold cut (full coverage). Fonts + OFL licence in `public/fonts/`. |
| `generateInventoryPurchasePDF` | A4 portrait | Olive `#565C3F` | Direct-purchase receipt: shop letterhead, gross + net weight, metal rate at acquisition, seller info, two signature lines, short reference id |

`fetchImageBuffer` (receipt PDF image fetch) must use a 5s `AbortController` timeout and fall back to `null` on failure. `pdfkit` is in `serverExternalPackages` in `next.config.ts`.

## Customer portal (public, token-based)

Each `Customer` has an unguessable `viewToken` (UUID, unique index). `/view/[token]` — public server-rendered read-only pledge statement using `calculateHybridInterest`. Exposes only `shopName`/`mobile` and that customer's pledges — no owner id, subscription status, or other customers. `isPortalBlocked` revokes access; portal polls `/api/portal-status/[token]`. QR codes via `qrcode.react`. Unauthenticated endpoints have no rate limiting (known gap). The portal's `Pledge.status` exhaustive map must include all four status values (`ACTIVE`, `RELEASED`, `OVERDUE`, `SOLD`) — adding a new status without updating this map causes a typecheck error.

## Data model notes

Full schema in [prisma/schema.prisma](prisma/schema.prisma). `CronCheckpoint` (`cron_checkpoints`) is the one tenant-less table — one row per cron job, no relations, written only by `evaluate-risk`. Cascade on delete: `User → Customer → Pledge → {PledgeItem, Transaction, PledgeAlert}`. **`PledgeAudit` is the exception — `onDelete: Restrict`, not Cascade** (migration `20260825190943_pledge_audit_restrict_on_delete`); a pledge with audit rows cannot be deleted at all. `User → InventoryItem` cascades. `User → PledgeItemType` (custom types) cascades. `User → Task` cascades. `Pledge → InventoryItem` uses `onDelete: SetNull`. Soft-deletes: `deletedAt` is declared on `User` and `Customer` only (NOT on `Pledge`) — but only `User.deletedAt` is ever written, by the Clerk `user.deleted` webhook. `Customer.deletedAt` is read as a filter throughout and written nowhere, because no customer DELETE route exists (see Known gaps). Money: `Decimal`. `FinancialSnapshot` unique on `userId + snapshotDate`. `Transaction` types: REPAYMENT_PRINCIPAL / REPAYMENT_INTEREST / TOPUP.

Key `InventoryItem` fields: `grossWeight` (physical), `netWeightOfGold` / `netWeightOfSilver` (server-derived, immutable after creation), `purity` (nullable), `acquiredCost` (cost basis — NOT cash paid to customer for pledge-sourced items), `amountOwedAt` (snapshotted at sale time, null for direct purchases), `acquiredMetalRate` (INR/gram at acquisition, null for OTHER or no price data — read-only after creation).

`FinancialSnapshot` contains **pledge-system metrics only** (LTV, risk tiers, loan amounts, weight of pledged gold/silver). Its `mtdNewPledges` / `mtdReleasedPledges` / `mtdLoanAmount` columns are declared but **never populated** — the evaluate-risk upsert payload has no `mtd*` key, and nothing reads them. ([app/api/dashboard/snapshot/route.ts](app/api/dashboard/snapshot/route.ts) used to compute same-named month-to-date figures live; they fed only the never-rendered `LoanOverview` and were removed with it. The dashboard shows no month-to-date figures.) Inventory data is **never stored here** — it is always computed live from `InventoryItem` rows at request time (see the `summary` block of [app/api/inventory/route.ts](app/api/inventory/route.ts)). Do not add inventory fields to `FinancialSnapshot`.

Cascade caveat — **half closed.** `PledgeAudit` is now `onDelete: Restrict` (migration `20260825190943_pledge_audit_restrict_on_delete`) and is additionally guarded in the delete route (`AUDIT_RECORDS_EXIST`), so release/sale audit records survive any pledge delete attempt. `Transaction` is still `onDelete: Cascade` — a part-payment ledger is still destroyed with its pledge, mitigated only by the `PENDING_TRANSACTIONS` 409 that `?confirmDelete=true` can override.

### Indexes
`Customer(userId, deletedAt)`, `Pledge(customerId, status)`, `Pledge(status, createdAt)`, `PledgeAudit(pledgeId, createdAt)`, `Transaction(pledgeId, createdAt desc)`, `MetalPrice(metal, createdAt desc)`, `PledgeAlert(userId, isRead)`, `PledgeAlert(userId, createdAt desc)`, `ExchangeRate(from, to, createdAt desc)`, `Customer.viewToken @unique`, `FinancialSnapshot @@unique(userId, snapshotDate)`, `FinancialSnapshot(userId, calculatedAt desc)`, `InventoryItem(ownerId, status)`, `InventoryItem(ownerId, sourceType)`, `InventoryItem(ownerId, createdAt)`, `InventoryItem(sourcePledgeId) @unique`, `PledgeItemType(userId)`, `PledgeItemType(isDefault)`, `Task(userId)`, `CronCheckpoint.jobName @id`. Add composite indexes for any new hot query path.

## Conventions

- Path alias `@/*` maps to repo root. Import Prisma types from `@prisma/client` — NOT from `@/src/generated/prisma` (divergent generated client; must be gitignored, not committed).
- Singleton Prisma client from [lib/prisma.ts](lib/prisma.ts) — never `new PrismaClient()`.
- API errors: client-facing error bodies are ALWAYS generic (`{ error: "Server Error" }` or a similar generic string), with an optional stable code, logged server-side. NEVER return `err.message`, `err.stack`, the raw error object, or a Prisma error's `.meta` (which can carry table/column/constraint names) in a response body.
  - `err.message` MAY be used **server-side only** — for control flow via sentinel comparison (e.g. `err.message === "ALREADY_RELEASED"` → 409) and in bounded `console.error` logs. Never in a response body.
  - **Server logs must not contain customer PII, full request bodies, secrets, or unbounded error dumps** (no `console.dir(err, { depth: null })`). Logs persist to disk on a VPS.
- Image uploads: Cloudinary via `lib/upload.ts`, which passes `resource_type: "image"` — Cloudinary rejects non-images server-side. No size cap anywhere (known gap).
- PDF: `pdfkit` ([lib/generatePDF.ts](lib/generatePDF.ts)), three exports. In `serverExternalPackages`.
- UI: shadcn primitives under `components/ui/` (Radix + `class-variance-authority` + `tailwind-merge`, Tailwind v4). Hindi terms in `lib/defaultTerms.ts`.
- Route groups: `(auth)`, `(UserDetails)`, `(CustomersDetails)`.
- Server-only helpers (e.g. `constantTimeEqual`) in their own `lib/` file, separate from client-importable utils.
- Currency display: use `toLocaleString("en-IN")` for exact amounts in financial comparisons. Use `formatCurrencyAbbr` only for axis labels or at-a-glance KPIs — abbreviation hides interest accrual when amounts are close.
- Inventory analytics: always computed live from `InventoryItem` rows. Never store pre-computed inventory aggregates anywhere. See the `summary` block in `GET /api/inventory` ([app/api/inventory/route.ts](app/api/inventory/route.ts)) for the canonical pattern.

## Required environment variables

`DATABASE_URL` (pooled — used by BOTH the app runtime and the Prisma CLI; see Prisma datasource gotcha), `DIRECT_URL` (currently read by nothing — retained as convention for direct/unpooled migrations; optional as wired today), Clerk (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `WEBHOOK_SECRET`, `NEXT_PUBLIC_CLERK_*` redirect URLs), `NEXT_PUBLIC_BASE_URL`, Cloudinary (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`), Razorpay (`NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_YEARLY`, `RAZORPAY_PLAN_HALF_YEARLY`), `ALPHA_VANTAGE_API_KEY`, `CRON_SECRET` (32+ chars).

**Production checklist:**
- `CRON_SECRET` and `RAZORPAY_WEBHOOK_SECRET` must be non-empty (Invariant 6).
- Use a new Clerk **production instance** — fresh keys, recreate JWT template.
- New clean Neon production database. Put its URLs in `.env.prod.local`, then run `DOTENV_CONFIG_PATH=.env.prod.local ALLOW_PROD_DB=1 npx prisma migrate deploy` then `DOTENV_CONFIG_PATH=.env.prod.local ALLOW_PROD_DB=1 npx prisma db seed` (see "Running against production deliberately"). The seed command runs `prisma/seed-defaults.ts`, which idempotently creates the 10 system-default `PledgeItemType` rows (`isDefault: true`, `userId: null`) and exits 0 whether it created rows or skipped existing ones. It contains no PII and no hardcoded user IDs, and is safe to run repeatedly. Verify in prisma studio that 10 default rows exist.
- Set `NEXT_PUBLIC_BASE_URL` to the production domain.
- Configure Razorpay webhook URL → `https://yourdomain.com/api/webhook/razorpay` (live mode + KYC).
- Configure Clerk webhook → `https://yourdomain.com/api/webhook/register` (events: `user.created`, `user.deleted`).
- Trigger `update-prices` cron once manually after first deploy to seed metal prices.
- On Vercel Hobby: `evaluate-risk` cron will time out past small pledge volumes — use VPS crontab instead.
- Functions run in `sin1`, next to the Singapore database ([vercel.json](vercel.json); see "Function region"). On a VPS, host it in Singapore for the same reason.

## Known gaps / not yet implemented

Deliberately tracked so reviews focus on real bugs rather than re-discovering these.

- **No request validation layer.** Hand-parsed inputs almost everywhere; `zod` is used only by the report `columns` param and bulk forfeit (`forfeitBodySchema` in [lib/pledgeForfeit.ts](lib/pledgeForfeit.ts)). Planned: `lib/validations/` Zod layer shared across both customer-create paths.
- **Divergent customer-create validation.** `add-customer` (FormData) enforces 10-digit mobile regex; `customers` POST (JSON) does not.
- **No rate limiting.** No limiter on any route — including unauthenticated surfaces (`/view/[token]`, `/api/portal-status/[token]`, `/api/cron/*`).
- **No webhook replay/idempotency protection.** Razorpay events are not deduped by event id, in either webhook. Signature verification proves authenticity, not freshness, so a replayed valid payload is reprocessed. Blast radius is small by construction — the handlers are near-idempotent (`activated`/`charged` short-circuits when already `active`; every branch writes a status derived from the payload rather than incrementing anything) — which is why this has not been prioritised. Planned if it does become a problem: `ProcessedWebhook(eventId unique)` table.
- **`verify-payment` replay-after-refund not handled.**
- **`create-subscription` can orphan Razorpay subscriptions** on repeated mints by expired/halted users.
- **Cascade-delete of `Transaction`** destroys part-payment history on hard pledge delete. (`PledgeAudit` no longer does — `onDelete: Restrict` + the `AUDIT_RECORDS_EXIST` route guard.) `Transaction` is arguably the same category of financial record as `PledgeAudit` — a part-payment ledger, not disposable — but today it is protected only by a `PENDING_TRANSACTIONS` 409 that the caller can override with `?confirmDelete=true`. Matching `PledgeAudit`'s `onDelete: Restrict` treatment would close this the same way; it requires a migration, same shape as `20260825190943_pledge_audit_restrict_on_delete`.
- **`pledgeDate` bounds not enforced** on create (future/far-past dates allowed).
- **No server-side upload SIZE cap** — applies to pledge item photos AND inventory direct-purchase photos. The whole file is read into a Buffer (`await file.arrayBuffer()`) before it is streamed to Cloudinary, so an oversized upload is unbounded decode and storage cost. MIME is *partially* covered: `lib/upload.ts` passes `resource_type: "image"`, so Cloudinary rejects non-images server-side rather than storing arbitrary files.
- ~~Part-payment flow has no UI.~~ **Implemented.** `POST /api/customers/[customerId]/pledges/[pledgeId]/transactions` records a `Transaction` (standard auth + ownership scoping; open pledges only; body must be a JSON object, else 400; amount via `parseCashAmount` — > 0, ≤ 2 dp, ≤ ₹10,00,00,000; type ∈ {REPAYMENT_PRINCIPAL, REPAYMENT_INTEREST, TOPUP}; optional note, a string ≤1000 chars; optional `transactionDate`, strict `YYYY-MM-DD`, not in the future, not before the pledge date — IST days, [lib/pledgeTransaction.ts](lib/pledgeTransaction.ts)). The pledge detail page (`app/(CustomersDetails)/customers/[customerId]/pledges/[pledgeId]/page.tsx`) has the form — type dropdown, amount, date, submit — plus read-only history. Note: the route stores the canonical 2-dp amount string as a `Prisma.Decimal`; it does not adjust the pledge balance (Transactions are a ledger, not applied to accrual).
- **`/api/ltv` (LTV page) counts every open pledge — ACTIVE and OVERDUE** (`OPEN_PLEDGE_STATUSES`), so its summary totals, tier counts and table include OVERDUE pledges.
- **The Active Pledges report counts ACTIVE only, not OVERDUE.** Nothing in production sets OVERDUE today; if that changes, include OPEN_PLEDGE_STATUSES there.
- **Active Pledges table is squeezed on mobile.** It is a hand-rolled CSS grid of up to 14 columns with no horizontal scroll and no card layout below `lg:`, so at phone width the columns crush. The column picker eases it (fewer columns, wider cells) but doesn't fix it; a `DataTable`-style card layout is out of scope of the picker work. (The Released and Customer tables have the same shape.)
- **Inventory reports not built.** Future: a Reports tab reading `action: "SOLD"` audits + `InventoryItem` rows.
- **No error monitoring** (no Sentry; `console.*` only). **No structured logging.** **Security headers** — the four base headers (X-Frame-Options DENY, X-Content-Type-Options nosniff, Referrer-Policy, HSTS) ARE implemented in `next.config.ts`, plus `Permissions-Policy` and a `Content-Security-Policy-Report-Only` header. Enforcing CSP is still deferred: Next.js App Router, Clerk, and Razorpay all inject inline scripts, so a strict nonce-based policy needs nonce plumbing first — the Report-Only header collects violations in the meantime. **Before switching Report-Only → enforcing (`Content-Security-Policy`), violations must be collected across a real Clerk sign-in flow AND a real Razorpay checkout, and the Clerk origin must change from `*.clerk.accounts.dev` to the production Clerk Frontend API host.** **Backup/DR: Neon defaults only.** **Cron: no retry/dead-letter/alerting on missed runs** (evaluate-risk does now checkpoint-resume and lock against overlapping runs via `CronCheckpoint`; `update-prices` has neither — it is cheap and idempotent, so it hasn't needed them).
- **Dev/ops scripts tracked in git.** Four one-off scripts are tracked and ship in a clone: [scripts/check-db-state.ts](scripts/check-db-state.ts), [scripts/migrate-item-types.ts](scripts/migrate-item-types.ts), [scripts/reconcile-subscriptions.ts](scripts/reconcile-subscriptions.ts), [scripts/backfill-released-audits.ts](scripts/backfill-released-audits.ts). They contain no secrets and no injection surface, but they are DB-mutating tooling. All four call `assertDbTarget` (dev by default; production only with `ALLOW_PROD_DB=1`). **Accepted for now** given a private repo with few collaborators — documented here so it is a decision, not an oversight. (`backfill-released-audits.ts` was previously documented as untracked; it is tracked.)
- **Customer PII in git history.** Two ledger-import scripts (`prisma/seed.ts`, `prisma/seed-ledger-entries-batch2.ts`) contained real customer PII (names, regions, loan amounts transcribed from a physical ledger) and used `new PrismaClient()` in violation of Invariant 9. They were **removed from the working tree** so they no longer ship to future clones, but they **remain in git history** — a history purge (`git filter-repo`/BFG + force-push) was **deliberately not performed**. The repo must stay private. `prisma db seed` now runs the PII-free `prisma/seed-defaults.ts`.
- **No `.env.example`.** Onboarding a new developer means reconstructing the env-var list from the checklist below. Optional: add a `.env.example` with placeholder values only (no real secrets) for developer onboarding.
- **`pledgeDate` is not validated server-side.** [app/api/customers/[customerId]/pledges/route.ts](app/api/customers/[customerId]/pledges/route.ts) checks the field is present and nothing else — no upper bound (future dates), no lower bound, no format check. `compoundingDuration` gets an allowlist and the money fields get explicit bounds; dates were missed. A malformed value reaches `new Date(pledgeDate)` as `Invalid Date` and surfaces as a Prisma 500 where it should be a clean 400. The `min`/`max` on the pledge-add date input are a **UI affordance only** and enforce nothing. The route is authed and tenant-scoped, so the realistic case is a malformed request from our own client — robustness, not security.
- **`--muted-foreground-subtle` on `--secondary` (dark) is 3.86:1.** The dark value was lightened to `#9C988B`, which clears 4.5:1 on `--background` (5.96), `--card` (5.30), `--card-alt` and `--muted` (4.85). It remains below target on `--secondary` (`#3A3D2E`); closing that would raise this level into `--muted-foreground` and collapse the three-level text ramp, so it is left as a known gap. Light mode was never affected.
- **`reports/customers` date-range filter cannot distinguish signal from noise.** `Customer` has no event-time column — the filter runs on `createdAt`. ~2,101 customers were bulk-imported on 2026-07-26 with `createdAt` defaulted to the import moment (see the `Customer.createdAt` gap below), so any date range that includes 2026-07-26 returns effectively all of them at once, and any range that excludes it returns ~0. This needs a PRODUCT decision, not a bug fix: either redefine the control as "customers with pledge activity in range" (join through `Pledge.pledgeDate`) and relabel it, or remove the control. Do not silently swap the underlying column without relabeling — that just moves the same confusion to a different date.
- **`Customer.createdAt` is permanently the import timestamp for ~2,101 migrated customers — unfixable.** Unlike `Pledge` (`pledgeDate`) and `PledgeAudit` (`releaseDate`), `Customer` has no event-time column to fall back to: `createdAt` is the only date it has, and for every customer loaded by the 2026-07-26 ledger migration it reads 2026-07-26 regardless of when that customer's first real pledge happened. This cannot be corrected retroactively — the true date was never captured and does not exist in the source workbook. The warning comment that explained this used to sit on `dashboard/snapshot`'s new-customers chart query; that query fed only the never-rendered `LoanOverview` and was removed with it, so **no code carries the warning today**. Two live readers use `createdAt` without it: [app/api/dashboard/monthly-performance/route.ts](app/api/dashboard/monthly-performance/route.ts) (query D, the "new customers" series — every migrated customer lands in July 2026) and [app/api/reports/customers/route.ts](app/api/reports/customers/route.ts) (the "Added On" column, also in the Customer Report export) — the `reports/customers` date-filter gap above is a direct symptom of this. Any new code that buckets, filters, or sorts on `Customer.createdAt` should carry a comment stating that it is the import timestamp for migrated customers.
- **`markAllRead` ignores `res.ok`.** Both call sites — [app/(UserDetails)/notifications/page.tsx](app/(UserDetails)/notifications/page.tsx) and [components/NotificationBell.tsx](components/NotificationBell.tsx) — `await fetch(...)` and then unconditionally mark every row read in local state, with no `try`/`catch` around the call. A failed PATCH (non-2xx, or a thrown network error) still flips the UI to all-read; in the `notifications/page.tsx` copy, a thrown error additionally skips the trailing `setMarkingRead(false)`, stranding the "Marking…" disabled button state. Lesser sibling of the `markOneRead` bug already fixed (`8908328`) — that one is awaited, checked, and reverted on failure; this one is neither.
- **`/api/pledges` has zero consumers.** [app/api/pledges/route.ts](app/api/pledges/route.ts) is a working, tenant-scoped GET route (summary counts, metalType/itemType/status filters, cursor pagination) but a repo-wide grep for any reference to the path — string literal or template — returns nothing outside the route file itself. It is a near-duplicate fork of [app/api/pledgeList/route.ts](app/api/pledgeList/route.ts) (158 vs 252 lines, overlapping filters). Candidate for deletion; re-verify zero consumers before deleting, since a grep can miss a dynamically-built URL.
- **`warnings` response field has no reader.** The Cloudinary non-fatal-upload fix (`16fabe7`) added a `warnings` array to five responses — [app/api/customers/[customerId]/pledges/route.ts](app/api/customers/[customerId]/pledges/route.ts) (pledge create), [app/api/add-customer/route.ts](app/api/add-customer/route.ts), [app/api/profile/route.ts](app/api/profile/route.ts) (PATCH), [app/api/inventory/route.ts](app/api/inventory/route.ts) (direct purchase), and [app/api/onboarding/route.ts](app/api/onboarding/route.ts) — but a repo-wide grep for `.warnings` outside `app/api` returns nothing. A failed photo upload now succeeds server-side and silently succeeds from the user's point of view too: the pledge/customer/profile/item saves, and nothing on screen says the photo didn't. Needs a follow-up UI change on all five flows to surface `warnings` (e.g. a toast or inline notice) before this fix is complete end-to-end.
- **`/api/customers` and `/api/ltv` are fully unbounded.** Neither [app/api/customers/route.ts](app/api/customers/route.ts) nor [app/api/ltv/route.ts](app/api/ltv/route.ts) takes a `take`/`cursor`/limit — both `findMany` the complete tenant-scoped set, and their pages filter/paginate client-side over the full payload. Correct today only because the full set is what the client needs anyway at current data volumes. Fragile in the same way already found and fixed elsewhere (pledge search, notifications, inventory taxonomy — `362c543`, `2f16e51`, `8908328`): if either route ever gains a `take` for performance reasons, client-side filtering silently starts operating on a partial page instead of the full set, with no error to signal it. No fix needed now — flagging the fragility so whoever adds pagination here also moves the filter server-side in the same change.
- **No release/sale reversal mechanism.** Once a pledge is released or sold, the closure is final by design — `PledgeItem` is write-once, `PledgeAudit` rows are `onDelete: Restrict`, and `InventoryItem.amountOwedAt` is stored once and never recomputed (Invariant 11). There is currently no way to undo a mistaken release or sale (wrong date, wrong amount, wrong pledge) short of creating a fresh pledge, which distorts pledge/release history and any report built on it. A correct fix is a compensating-entry model — a reversal `PledgeAudit` row that references the original and nets it out — not an `UPDATE` of the original row. Noted as a real future feature; not currently designed.
- **No right-to-erasure / customer anonymization.** `Customer.deletedAt` is declared and read as a filter everywhere but never written (see Declared-but-unused schema below) because no customer DELETE route exists — and even a hard delete route would be blocked by design for any customer with closed pledges, since `PledgeAudit.pledge` is `onDelete: Restrict`. The correct future approach is field-level anonymization on request — strip `name`/`mobile`/`address`/photos, keep the transactional rows (`Pledge`, `PledgeAudit`, `Transaction`, `CashEntry`) intact for the financial record — not deletion. **The customer's name is also copied onto cash-book entries** (`cash_entries.partyName`, kept on purpose so it survives deletes — find them by `customerId`, plus by `pledgeId`/`transactionId` of the customer's pledges, since a pledge delete nulls those links), so anonymization must blank `partyName` on those rows too, or the name stays in the cash book. Not currently designed or built.
- **No self-serve ledger import.** The most recent one-off ledger migration, `prisma/seed-binnu-gold-migration.ts`, is gitignored (`prisma/seed-*-migration.ts` in `.gitignore` — never enters git history, unlike the two scripts described in the Customer PII gap above) but is not a reusable feature: it is a single script written against one workbook. A user-facing import needs, at minimum: a two-phase validate-then-commit flow; a real `Import`/`ImportedRecord` table pair to track what was imported and let it be inspected or rolled back (not a text-tag hack on existing rows); chunked, resumable commit for large files; an explicit, user-supplied event date per record instead of `@default(now())` (this is exactly how the `Customer.createdAt` gap above was created); and item-type validation against the FULL `PledgeItemType` catalogue (defaults + the importing user's own custom types), not just a subset. Not currently designed or built.

### Declared-but-unused schema (deliberate)

Verified by grep, not assumed. Each of these is a schema field the code reads or never touches but never writes. They are listed so a future session doesn't "discover" one and treat it as a bug or wire it up speculatively.

- **`Pledge.status = OVERDUE` is never written.** No maturity-date concept exists in the domain, so nothing can compute overdue-ness — the status is redundant by design, not unfinished. The enum value is retained rather than migrated off a live DB (an enum removal is a destructive migration for zero benefit), and every read path handles it correctly. **Keep writing OVERDUE into accept-lists** — the four-spot ACTIVE/OVERDUE contract stays as-is, so the day a maturity concept lands nothing has to be re-audited.
- **`Customer.deletedAt` is never written.** No customer DELETE route exists — [app/api/customers/[customerId]/route.ts](app/api/customers/[customerId]/route.ts) exports `GET` and `PATCH` only. The `deletedAt: null` filters throughout are correct and should stay; they cost nothing and are already right for the day a delete route is added. `User.deletedAt` *is* written, by the Clerk `user.deleted` webhook.
- **`FinancialSnapshot.mtd*` columns are never populated.** `mtdNewPledges` / `mtdReleasedPledges` / `mtdLoanAmount` are declared with defaults of 0 and absent from the evaluate-risk upsert payload. Nothing computes month-to-date figures any more: [app/api/dashboard/snapshot/route.ts](app/api/dashboard/snapshot/route.ts) once built them live (local variables with the same names) for the never-rendered `LoanOverview`, and they were removed with it. Do not read these columns; if month-to-date figures come back, compute them live like the rest of the dashboard.

### Accepted operational trade-offs (deliberate)

- **No server-side subscription enforcement on mutating routes.** `SubscriptionGuard` is a client component and `proxy.ts` enforces sign-in only, so a lapsed user holding a valid Clerk session can still call mutating endpoints. Every such route remains correctly tenant-scoped, so this is **revenue leakage, not data exposure**. If it becomes a product requirement it belongs in one shared server-side guard, not per-route. (Restated from Security posture below — same decision, recorded in both places on purpose.)
- **CI does not run `next build`.** The workflow is scoped to a correctness gate — typecheck, test, lint — with no build, deploy, or secrets. A build would need real env values in CI to get past config load, which is exactly what this workflow is designed to avoid. The consequence is real and accepted: build-time-only breakage (dynamic imports, server/client boundary violations) will pass CI. Run `npm run build` locally when a change touches those, per the Commands section.

## Mobile-First Redesign — In Progress

Full recon and running notes live in [MOBILE_AUDIT.md](MOBILE_AUDIT.md) — check its STATUS block before picking up this work.

### Current status
- **Priority (2026-11-10): the core daily flow first, fully mobile-ready** — find customer → add customer → view customer → add pledge → view pledge → release pledge (single and bulk). Pages outside the flow wait.
- **Phase 1 foundation complete**: token consolidation, nav shell, Sheet primitive (`8218e29`, `5296fb0`).
- **Phase 2 verified (380px, both themes, `/impeccable` review):** `/customers/[id]/pledges/add`, `/customers/[id]`.
- **Pledge detail `/customers/[id]/pledges/[pid]` — done, light mode** (owner's real-data check pending; dark not yet verified). Mobile layout is a separate component, `components/pledge/PledgeDetailMobile.tsx`, shown below `lg:`; the desktop markup in the page is unchanged and `hidden lg:flex`.
- **Shell top bar:** below `lg:` the breadcrumb is hidden; the bar shows the "Lekha-Jokha" brand (→ `/dashboard`) left, bell + avatar right, 48px tall. `--topbar-h` is 48px, 58px at `lg:`, and the header reads it. Desktop breadcrumb drops record-id segments ("Lekha-Jokha / Customer / Pledges").
- **Built mobile-first, not formally verified:** inventory item detail + sell (`67c1a18`), `/cash-book` (`57ba086`), quick-actions picker (`33bb208`).

### Phase 2 handoff (picking this up cold)

**Shared primitives — build on these, don't hand-roll.**
- `components/ui/StickyActions.tsx` — bottom action bar. Wrap the buttons; it owns z-30, the offset above the bottom nav, and its own in-flow spacer (so the page needs no `pb-*`). Suppresses the FAB while mounted. Optional `contentMaxWidth` (px) caps and centres the actions below `lg:` for a page whose column is capped (pledge detail: 640); omit it and the bar is unchanged.
- `components/ui/DataTable.tsx` — real `<table>` at `lg:`, card-per-row below. Columns declare a card role (`identity` / `primary` / `trailing` / `body` / `hidden`); pass `tableOrder` to keep a page's existing desktop column order. Also exports `StatusBadge` bound to `--status-*` / `--risk-*`.
- `components/ui/DetailParts` — pledge-detail building blocks (`a30d4f4`); reuse them on the release page.

**`/customers/[id]/pledges/add` — COMPLETE.**
`c2d99a2` removed three fabricated header values (permanently-on price banner, hardcoded Risk Score 0, "Member since 2022"). `2d444f4` made it reachable on touch: item actions moved from a hover-only menu to a Sheet, `CustomDatePicker` + `getCalendarDays` deleted (158 lines) for a native date input, all targets >= 44px, weights moved to `type="text" inputMode="decimal"`. `0c3db42` added StickyActions, inline validation via a separate `validateForm()`, and killed all three `alert()` calls. `046cb73` tokenised the surfaces (82 hex -> 2).

**Core-flow queue, in order:** ~~verify pledge detail~~ (done) → `/add-customer` (next) → `/customers` (list) → `/customers/[id]/pledges/[pid]/release` (risk-flagged, layout only) → `/customers/[id]/release-bulk` (risk-flagged, layout only) → manual phone test script for the whole flow. Then, waiting: `/dashboard`, `/view/[token]`, and the rest listed in MOBILE_AUDIT.md STATUS.

**Per-page pattern:** audit current problems → propose the mobile layout with options for every design decision → wait for approval → build → verify at 380px light + dark + edge cases → `/impeccable` audit + critique (reviewer only) → report with "Inspect this". `npm run build` before reporting a page done. For risk-flagged pages, list every handler left untouched.

**Open backlog** (also in Known gaps above): server-side `pledgeDate` validation; remaining hex debt per page; deferred empty states (zero-pledge, no-metal-price, no-snapshot).

**Measuring gotcha:** a change to a token in `globals.css` needs `rm -rf .next` and a dev-server restart before any measurement of it is meaningful — Turbopack will otherwise serve the old value and the check silently passes against stale CSS.

### Architectural decisions locked in
These were deliberately decided during Phase 1. Future sessions must respect them — don't rediscover or silently overturn; if one seems wrong, ask before changing it.

- **Single design system:** shadcn's semantic token *names* now carry the Olive brand's *values* (not shadcn's default achromatic palette). Don't revert to shadcn defaults or reintroduce a second token system.
- **`.dark` is the live dark-mode class; `.dark-mode` has been removed.** `ThemeProvider` toggles `.dark`. (Prior to this, `.dark-mode` was the only live class and `.dark` was dead — see MOBILE_AUDIT.md corrections.)
- **Nav has one source of truth: `navConfig.ts`**, with each item tagged `surfaces: ["sidebar","bottom","more"]`. Do not fork the nav list for mobile vs. desktop — extend the `surfaces` tagging instead of duplicating entries.
- **Mobile shell:** bottom nav (4 items) + FAB (opens a Customer Picker → routes to `/customers/[customerId]/pledges/add`) + More sheet (6 route items — Cash book added after Phase 1 — + 3 account controls). No hamburger drawer on mobile.
- **Desktop shell:** existing sidebar retained, using prefix-match active state (not exact-match).
- **Sheet primitive (`components/ui/Sheet.tsx`) is the ONLY modal/sheet component.** Do not hand-roll new `fixed inset-0` modals — the codebase already has 9 of those from before this redesign; route new work through Sheet instead of adding a 10th ad hoc modal.
- **Z-scale contract:** content `z-0`, sticky action bar `z-30`, bottom nav `z-40`, FAB `z-45`, sheet backdrop `z-50`, sheet content `z-51`. Documented in `navConfig.ts` — don't diverge from it.
- **`--bottom-nav-h` CSS var is 56px.** Any sticky-bottom UI on mobile must anchor at `bottom: calc(var(--bottom-nav-h) + env(safe-area-inset-bottom))`.
- **Use `h-[100dvh]`, not `h-screen`, at the shell root** — and for any future full-viewport container.
- **`--muted-foreground-subtle` is a 3rd text level** (`#6F6F6F` light, `#908D81` dark). It preserves a 3-level text hierarchy — don't collapse it back to 2 levels.

### Deferred work / greppable TODO markers
- `TODO(i18n)` markers in `navConfig.ts` and `MoreSheet.tsx` for English-only nav labels: "Buy Inventory", "Notifications", "Tasks", "More", plus theme/language toggle strings. Handle as a batch i18n pass, not piecemeal.
- ~2,434 hardcoded hex colours across 34 screen files (~988 are exact re-hardcodes of existing tokens). Planned as a screen-by-screen mechanical migration during Phase 2 screen redesigns — hex→token mapping table is in MOBILE_AUDIT.md's Step 1e report.
- Three routes share the `BarChart3` icon (`/reports`, `/ltv`, `/pledgeList`) — assign distinct icons in Phase 4 polish.
- Logout SVG uses hardcoded `fill="#e3e3e3"` — tokenize in Phase 4 polish alongside the untokenized-hex sweep.

### Risk-flagged screens (restated from MOBILE_AUDIT.md §9)
`pledge create/release/sell/bulk-release`, `inventory buy/sell` — UI shell changes only. Same props in, same handlers out, same validation. Do not touch interest calculation, LTV, risk scoring, weight splits, or transaction/audit creation on these screens (see Invariants 2, 3, 8, 11, 12).

### Verification methodology for future sessions
- Use CDP `Emulation.setDeviceMetricsOverride` for viewport sizing — `--window-size` clamps at ~500px minimum and is unreliable for phone-width testing.
- Read `window.innerWidth` on-page to confirm the actual viewport rather than trusting the requested size.
- `Emulation.setFocusEmulationEnabled` is required for `focusin` events to fire during automated testing.
- Pin theme explicitly when taking screenshots — `prefers-color-scheme` fallback yields byte-identical light/dark captures otherwise.
- Verify token migrations against both the `var(--x)` and `var(--x, fallback)` forms — a first-pass grep for the bare form alone will miss fallback usages (see MOBILE_AUDIT.md corrections).

## Security posture (audited)

Summary of what a security audit verified, so future reviews don't re-litigate settled ground. Do not reintroduce anything in "Fixed during audit."

### Verified clean (as of this audit)
- **Tenant scoping is universal.** Every authenticated API route resolves identity via `auth()` → `prisma.user.findUnique({ where: { clerkUserId } })` → internal `user.id`, and scopes all domain queries by that id — directly or through the owner relation (see Invariant 1).
- **All five public surfaces use their correct mechanism:** Razorpay HMAC (`/api/webhook/razorpay`), Svix signature (`/api/webhook/register`), and **two distinct cron secret schemes** — `Authorization: Bearer <CRON_SECRET>` for `update-prices`, `x-cron-secret: <CRON_SECRET>` for `evaluate-risk` — plus token + `isPortalBlocked` for the customer portal (`/view/[token]`, `/api/portal-status/[token]`).
- **All secret comparisons use `constantTimeEqual` and fail closed** on empty/missing env values (Invariant 6).
- **All raw SQL is parameterized.** No `$queryRawUnsafe` / `$executeRawUnsafe` exists anywhere (grep returns zero). The only raw SQL touching user input is [app/api/dashboard/region-search/route.ts](app/api/dashboard/region-search/route.ts), which parameterizes both `${user.id}` and the search term `${q}` in a Prisma tagged template.
- **No env file is tracked in git or present in git history.** `.gitignore` covers `.env*`.
- **No hardcoded secrets.** The only `NEXT_PUBLIC_` vars referenced in application code are `NEXT_PUBLIC_BASE_URL` and `NEXT_PUBLIC_RAZORPAY_KEY_ID`, both genuinely public by design. (Clerk's `NEXT_PUBLIC_CLERK_*` vars are read by the Clerk SDK, not app code, and are also public by design.)
- **Every UI-gated state transition is independently re-enforced server-side**, with atomic `updateMany` + `count === 0` guards (release, bulk-release, sell-to-inventory, inventory sell).
- **No portal enumeration oracle.** Portal denial responses do not distinguish "token not found" from "token blocked."

### Fixed during audit (do not reintroduce)
- **Cross-tenant PII leak in the pledge receipt route.** It queried `{ id: pledgeId, customerId }` with **no `userId` relation**, letting any authenticated tenant fetch another tenant's receipt PDF. This is the exact incident Invariant 1 documents — it has been reintroduced once already. Every pledge lookup by URL id MUST include `customer: { userId: user.id }`.
- **Raw `err.message` returned to clients** from the onboarding route.
- **Unbounded `console.dir(err, { depth: null })`** writing Prisma query context and form PII to disk logs.
- **Debug `console.log` statements** writing customer names and full item details to server logs from the receipt route.

### Known accepted risk (not a blocker)
- **Subscription status is NOT enforced on any data-mutating API route.** `SubscriptionGuard` is a client component; `proxy.ts` enforces sign-in only. A lapsed user holding a valid Clerk session can still call mutating endpoints. Because every route remains correctly tenant-scoped, this is **revenue leakage, not a data-exposure risk**. If enforcement becomes a product requirement, it belongs in a shared server-side guard, not per-route.


# Import feature: rules for Claude Code

These rules apply to all work on the Excel/CSV import feature.
Full spec: `docs/import-feature.md`. Read it before every session.

## 1. Branch and isolation

- Work only on branch `feature/excel-import`. At the start of every session run `git branch --show-current`. If it is not that branch, stop and tell me.
- Never push, merge, rebase, reset or switch branches. I push and open the pull request myself.
- New code lives only in:
  - `lib/import/**` (logic, schemas, normalizers, AI mapping, import-only helpers)
  - `app/api/import/**` (API routes)
  - the import page under `app/**/import/**`
  - `components/import/**`
  - `tests/import/**`
  - `samples/**` and `docs/import-*.md`
  - new folders in `prisma/migrations/`
- Editing **any existing file** outside those paths needs my approval first. That includes `prisma/schema.prisma`, `package.json`, `proxy.ts`, `next.config.ts`, `vitest.config.ts`, layouts, `components/layout/navConfig.ts`, shared `components/ui/*` and existing `lib/*`. Tell me the file, why, and the exact change.
- Do not fix, refactor or reformat unrelated code, even if it looks wrong. Write it in `docs/import-notes.md` under "Found, not fixed".
- Migrations are additive only: new tables and the `IMPORTED` value in `AuditAction`. Never drop, rename or change existing columns. Never run `prisma migrate reset`, `prisma db push` or `prisma migrate deploy`. Run `prisma migrate dev` only after confirming with me that the database is the Neon branch `import-dev`.
- Never read or print `.env*` files or secrets. If you need a config value, ask me.
- Never open, copy or use the real customer files in the repo root (`*_migration.xlsx`, `seed-*-log.json`). Test data comes only from `samples/`.
- The feature sits behind the server-side flag `IMPORT_FEATURE_ENABLED` (off by default). With the flag off, the app must behave exactly as it does today.

## 2. Decisions: ask me first

Use the AskUserQuestion tool, with 2–4 options, your recommendation first and the trade-offs of each, **before**:

- any change to `schema.prisma` or any migration
- adding, removing or upgrading a dependency
- anything touching auth, tenant scoping, subscription checks or `proxy.ts`
- anything that deletes data (including undo and retention cleanup)
- changing `lib/import/targetSchema.ts` or its tests
- anything that differs from `docs/import-feature.md`, or that the spec leaves open (its section 15 lists known ones)
- anything shop owners will see: wording of questions, steps of the flow, what a button does

Do not ask about routine implementation details (variable names, helper structure, test layout). Decide those and list them in the phase summary.

## 3. Production bar for every phase

- `npx tsc --noEmit`, `npm test`, `npx eslint . --config eslint.config.ci.mjs` (no new errors), no new strict-lint errors in new files, and `npm run build` all pass.
- DB tests run only with `IMPORT_DB_TESTS=1`, only against `import-dev`, behind the existing `assertDbTarget` guard.
- Every import API route:
  - checks the Clerk session and resolves the internal `User.id`
  - checks the subscription **on the server**
  - checks `IMPORT_FEATURE_ENABLED`
  - scopes every query to that user
  - validates input with Zod
  - returns no stack traces and no personal data in errors
- Tests include a cross-tenant test: shop A cannot read, edit, commit or undo shop B's import.
- No personal data (names, mobile numbers, Aadhaar, file contents) in logs, and nothing sent to the AI beyond the masked sample defined in the spec.
- End every phase with: what was built, files changed, how it was tested, decisions you made on your own, and open questions.

For this feature, ignore any earlier instruction in this file about .env.prod.local or running commands against the production database. Never run anything against production.