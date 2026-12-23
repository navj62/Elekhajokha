# Import feature: open items

## Owner to confirm

- [ ] Production database password rotated.
- [ ] GitHub branch protection on `main`.
- [ ] Vercel general Preview `DATABASE_URL` does not point at production.
- [ ] Groq data-usage terms read.

## Fix on main

- [x] `SOLD` pledges shown as still owed: customer portal (`app/view/[token]/page.tsx`) and the customer page "Outstanding". **Fixed: portal in `e98deee`, customer page "Outstanding" in `6b8a9b0`.**
- [x] Item-types API (`app/api/item-types/route.ts`) only trims labels, and the unique index is exact, so a label differing only in inner spaces can be created as a duplicate; collapse inner spaces before the check. **Fixed: `normalizeItemTypeLabel` trims and collapses inner spaces and keeps the owner's spelling (no case change, so "22K Ring" and "SBI" are stored as typed). The POST refuses a label whose `itemTypeLabelKey` (trimmed, spaces collapsed, lower-cased) matches any default or the shop's own type, including saved labels with irregular spacing. Saved labels were not changed.**
- [x] ThemedSelect cannot be opened from the keyboard (`components/ui/ThemedSelect.tsx`; details in `docs/import-notes.md`, Phase 5 "Found, not fixed"). **Fixed in `e98deee`.**
- [x] ThemedDatePicker highlights the wrong 'today' between 00:00 and 05:30 IST (`components/ui/ThemedDatePicker.tsx:154`; display only, the value it sends is correct). **Fixed in `e98deee`.**
- [x] Item-types API: deleting a custom type does not check whether it is used (`app/api/item-types/[id]/route.ts`). **Fixed: DELETE checks `pledgeItem.count` + `inventoryItem.count` and returns 409 `IN_USE` when > 0.** The race where the same label is created concurrently is not closed; see the next item.
- [ ] Item types: case-only race. The unique index `(userId, label)` is exact-case and the POST duplicate check is check-then-act, so two concurrent creates for one shop (two POSTs, or a POST and an import commit chunk) can store "Ring" and "ring" side by side. Separately, `NULL` `userId` is distinct in that index, so a concurrent create can still add a custom type that shadows a default. Fix on main with an additive migration (e.g. a partial unique index on `(userId, lower(label))` plus a guard against shadowing defaults). Migration `20261223000000_pledge_item_type_case_constraints` tried this on this branch, was never run on any database, and was reverted.
- [ ] Item types: DELETE `/api/item-types/[id]` counts uses with an exact `itemType: type.label`, so a type still used by pledge items or inventory stored under other capitals ("ring set" against the type "Ring Set") can be deleted; the import's matching treats them as the same type. Fix on main: count with `mode: "insensitive"` (or the same key the POST uses). Found in the Item types review, 2026-12-23; not changed.
- [ ] Item types: `itemTypeLabelKey()` (`lib/normalizeItemTypeLabel.ts`, used by the item-types POST) and the import's `labelKey()` can give different keys for one label, so the POST and the import can disagree on whether two labels are the same type. Unicode form: `labelKey` applies NFC, `itemTypeLabelKey` does not ("Café" written with a combining accent U+0301 against the precomposed é; Devanagari ड़ typed as the single letter U+095C, which NFC turns into ड + nukta U+0921 U+093C, so "कड़ा" typed both ways). Zero-width space U+200B: the import's cleaning turns it into a space, JS `\s` does not match it, so "Ring\u200B" is "ring" for the import and "ring\u200b" for the POST. NBSP, U+2000–200A, U+202F, U+FEFF agree; ZWJ/ZWNJ agree. Fix on main: one shared key function. Found 2026-12-23; not changed.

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
- [ ] `npm audit`: 11 findings remain after `9384cc9`.
- [ ] Final Opus review, including the `parse.ts` zip checks and the raw SQL inserts. Not done yet.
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
