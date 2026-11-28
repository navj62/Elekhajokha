# Import feature: open items

## Owner to confirm

- [ ] Production database password rotated.
- [ ] GitHub branch protection on `main`.
- [ ] Vercel general Preview `DATABASE_URL` does not point at production.
- [ ] Groq data-usage terms read.

## Fix on main

- [ ] `SOLD` pledges shown as still owed: customer portal (`app/view/[token]/page.tsx`) and the customer page "Outstanding".
- [ ] Item-types API (`app/api/item-types/route.ts`) only trims labels, and the unique index is exact, so a label differing only in inner spaces can be created as a duplicate; collapse inner spaces before the check.

## Preview setup for this branch

- [ ] Clerk dev keys.
- [ ] Razorpay test keys.
- [ ] Cloudinary.
- [ ] `NEXT_PUBLIC_BASE_URL`.
- [ ] `AI_*` keys.
- [ ] `DATABASE_URL` and `DIRECT_URL` set to the import-dev host `ep-super-poetry-azphjvpi`.
- [ ] Previews re-enabled in `vercel.json`.

## Phase 5

- [ ] The screens.
- [ ] Owner reviews all owner-facing messages (undo refusals, failures, questions).

## Phase 7

- [ ] 7-day retention cleanup job.
- [ ] An overall time cap on undo and chunk retries within the 60 s limit.
- [ ] `npm audit`.
- [ ] Final Opus review, including the `parse.ts` zip checks and the raw SQL inserts.
- [ ] Re-measure the 2,000-row timings from a Vercel preview (next to the database); if over the limits there, reduce the chunk size or speed up the re-stage.

## Manual checks on a phone

- [ ] A real Released PDF export.
- [ ] Imported `RELEASED` and `SOLD` pledges on the detail, release, sell and report screens.

## Go live

- [ ] Owner reviews the PR and squash-merges.
- [ ] Back up production (a Neon branch) before applying the import migrations to production.
- [ ] `IMPORT_FEATURE_ENABLED` and `AI_*` set in Production, with the flag off.
- [ ] Enable for the owner's test shop, then for real shops.
- [ ] Delete the import-dev branch.
