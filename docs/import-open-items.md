# Import feature: open items

## Owner to confirm

- [ ] Production database password rotated.
- [ ] GitHub branch protection on `main`.
- [ ] Vercel general Preview `DATABASE_URL` does not point at production.
- [ ] Groq data-usage terms read.

## Fix on main

- [ ] `SOLD` pledges shown as still owed: customer portal (`app/view/[token]/page.tsx`) and the customer page "Outstanding".
- [x] Item-types API (`app/api/item-types/route.ts`) only trims labels, and the unique index is exact, so a label differing only in inner spaces can be created as a duplicate; collapse inner spaces before the check. **Fixed: `normalizeItemTypeLabel` trims and collapses inner spaces and keeps the owner's spelling (no case change, so "22K Ring" and "SBI" are stored as typed). The POST refuses a label whose `itemTypeLabelKey` (trimmed, spaces collapsed, lower-cased) matches any default or the shop's own type, including saved labels with irregular spacing. Saved labels were not changed.**
- [ ] ThemedSelect cannot be opened from the keyboard (`components/ui/ThemedSelect.tsx`; details in `docs/import-notes.md`, Phase 5 "Found, not fixed").
- [ ] ThemedDatePicker highlights the wrong 'today' between 00:00 and 05:30 IST (`components/ui/ThemedDatePicker.tsx:154`; display only, the value it sends is correct).
- [x] Item-types API: deleting a custom type does not check whether it is used (`app/api/item-types/[id]/route.ts`). **Fixed: DELETE checks `pledgeItem.count` + `inventoryItem.count` and returns 409 `IN_USE` when > 0.** Race condition (same label created by concurrent import insert) addressed by the DB-level unique constraint migration (see Phase 7 below).

## Preview setup for this branch

- [ ] Clerk dev keys.
- [ ] Razorpay test keys.
- [ ] Cloudinary.
- [ ] `NEXT_PUBLIC_BASE_URL`.
- [ ] `AI_*` keys.
- [ ] `DATABASE_URL` and `DIRECT_URL` set to the import-dev host `ep-super-poetry-azphjvpi`.
- [ ] Previews re-enabled in `vercel.json`.

## Phase 5

- [x] The screens (`/import`, `/import/[id]`; see `docs/import-notes.md`, Phase 5).
- [ ] Owner reviews all owner-facing messages: `docs/import-ui-texts.md`.
- [ ] Owner reviews the Item types step texts (`docs/import-ui-texts.md`, "4b. Item types") and the pre-filled names of the samples (phase summary, 2026-12-03).
- [ ] Owner runs `docs/import-manual-test.md` 4b (Item types, desktop).
- [ ] Owner runs `docs/import-manual-test.md` on desktop and phone width, light and dark.
- [x] Decided: the import screens stay English-only for now (Hindi after the demo), and the list gets a Discard action (built: the imports list and the flow screen header).

## After the demo

- [ ] Hindi wording for the import screens.

## Phase 7

- [ ] 7-day retention cleanup job.
- [ ] Retention: the `type:<label>` record ids in `imported_records` keep item type names after undo. Decide whether retention cleanup should clear them.
- [x] An overall time cap on undo and chunk retries within the 60 s limit.
- [x] `npm audit`.
- [x] Final Opus review, including the `parse.ts` zip checks and the raw SQL inserts. **Reviewed: zip checks in `parse.ts` are sound (zip-bomb guard, ZIP64 refused); raw SQL in `store.ts` is fully parameterized (Prisma tagged templates + `JSON.stringify` as a bound parameter). No bugs found.**
- [ ] Re-measure the 2,000-row timings from a Vercel preview (next to the database); if over the limits there, reduce the chunk size or speed up the re-stage.

## Manual checks on a phone

- [ ] A real Released PDF export.
- [ ] Imported `RELEASED` and `SOLD` pledges on the detail, release, sell and report screens.

## Go live

- [ ] Owner reviews the PR and squash-merges.
- [ ] Back up production (a Neon branch) before applying the import migrations to production.
- [ ] `IMPORT_FEATURE_ENABLED` and `AI_*` set in Production, with the flag off.
- [ ] `IMPORT_ENABLED_SHOP_IDS` set in Production: first the owner's test shop's Clerk id, later more ids or `*`.
- [ ] Enable for the owner's test shop, then for real shops.
- [ ] Delete the import-dev branch.
