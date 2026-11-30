# Import feature: manual test on a laptop (Phase 5)

A step-by-step check of every import screen with the four files in `samples/`. Plan about an hour. Tick each box; anything that does not match goes to `docs/import-notes.md` (or straight back to Claude).

Expected numbers are the owner-confirmed ones in `docs/import-samples.md` ("Staging results"). They hold when the columns are chosen as in `samples/expected/<file>.json`, the shop has only the 10 standard item types and no customers with the same names.

---

## 0. Set up

- [ ] Database: `.env` and `.env.local` point at the Neon branch **import-dev** (host `ep-super-poetry-azphjvpi`). Never production.
- [ ] Migrations applied on import-dev (`npx prisma migrate status` shows nothing pending).
- [ ] In `.env.local` (you set these; Claude does not read `.env*` files):
  - `IMPORT_FEATURE_ENABLED=true`
  - `IMPORT_ENABLED_SHOP_IDS=<your Clerk user id>`. Find it in the Clerk dashboard → Users → your user → "User ID" (starts with `user_`). Several ids: separate with commas. `*` = every shop.
  - Optional, for automatic column suggestions: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`. Leave them out for the manual-mapping test (step 3b).
- [ ] Clear the build cache and start: `rm -rf .next && npm run dev`, open http://localhost:3000 and sign in.
- [ ] The account has an active subscription or trial.
- [ ] Phone width: Chrome DevTools → device toolbar → a 380 px wide phone (e.g. a custom 380 × 800 device). Do every screen once at phone width and once at desktop width, in light **and** dark theme (sidebar/More sheet → Dark Mode).

## 1. The feature is only there for listed shops

- [ ] With your id in `IMPORT_ENABLED_SHOP_IDS`: the sidebar (desktop) and the More sheet (phone) show **Import**, just above Settings on the phone. The bottom bar does not change.
- [ ] Set `IMPORT_ENABLED_SHOP_IDS=` (empty), restart `npm run dev`, reload: no **Import** entry; http://localhost:3000/import shows the app's 404 page; http://localhost:3000/api/import/enabled answers 404.
- [ ] Set `IMPORT_FEATURE_ENABLED=false` with your id still listed: same as above (the master switch wins).
- [ ] Put your id back, `IMPORT_FEATURE_ENABLED=true`, restart. The entry is back.

## 2. Upload (`/import`)

- [ ] The page shows "Import from Excel", the **New import** card and **Your imports** ("No imports yet…" on a fresh shop).
- [ ] Choose a `.pdf` or `.xls` file: "Only .xlsx and .csv files can be imported." and nothing is sent (DevTools Network: no POST).
- [ ] Choose a file larger than 4 MB: "The file is larger than 4 MB." and nothing is sent.
- [ ] On a phone the picker offers spreadsheets (both the extension and the type are given to the picker).
- [ ] **Several sheets:** make a copy of `samples/2_jeweller_contacts_masked.xlsx`, open it in Excel/Numbers and add a second sheet. Upload it: a sheet "Which sheet?" lists both sheets. Choose `Contacts`: the import opens on **Columns**. DevTools Network: two POSTs to `/api/import`, the second one with the same file and the sheet name. In **Your imports** only one import is listed (the sheet list is not stored).
- [ ] Discard that test import later (step 7b) or leave it; it counts as one of today's 10 uploads either way.

## 3. Columns (mapping review)

### 3a. With automatic suggestions (AI configured)

- [ ] Upload `samples/1_php_ledger_export.csv`. "Reading your columns…" shows, then every field with its column, a "Suggested · N% sure" chip, and up to three sample values ("For example: …") from your file.
- [ ] Fields the AI was unsure of show a yellow "check" note.
- [ ] **Refresh during "Reading your columns…"** (reload the tab while it shows): the screen says "Your columns are still being read in another window…" and then shows the same suggestion. In prisma studio, the import's `aiCalledAt` was set **once** and did not change; the shop's AI count for today went up by one only.
- [ ] **Refresh after the suggestion is shown:** DevTools Network shows **no** POST to `/mapping`; the stored suggestion is shown as it was.
- [ ] Change one field's column: its chip becomes "You".
- [ ] Choose columns as in `samples/expected/1_php_ledger_export.json`, then **Use these columns**. The import moves to **Questions**.

### 3b. Without AI (manual)

- [ ] Remove the `AI_*` lines, restart. Upload `samples/2_jeweller_contacts_masked.xlsx` (the original). The source line says "Automatic suggestions are off. Choose the column for each field yourself." Every field says "Not in this file".
- [ ] Press **Use these columns** without a name column: "Choose the column with the customer's name."
- [ ] Choose the layout "Customers only (no pledges)": the Pledge and Item groups disappear.
- [ ] Map as in `samples/expected/2_jeweller_contacts_masked.json` and continue.
- [ ] (If you have used 5 AI suggestions today, a new upload says "Today's automatic suggestions are used up…": same manual screen.)

### 3c. Changing the columns later

- [ ] On sample 1, answer the "rates per month or per year" question (step 4), then go back to **Columns**, change the interest-rate column to another one and press **Use these columns**: a sheet says "1 answer you gave about this file's values will be asked again…". **Keep the old columns** leaves everything as it was; **Change columns** asks the rate question again. Set the column back afterwards.

## 4. Questions

Sample 1 before any answer: **7 steps, 31 decisions** (region, single weight column, purity, rate unit, compounding, Item setup (10 lines), Possible duplicate people (12 names)).

- [ ] The header shows "7 steps left · 31 decisions" and the questions one at a time ("Question 1 of 5"), with the arrows to move between them.
- [ ] **Nothing is pre-selected** in any question.
- [ ] Region: choose "One region for all customers"; a text box appears; **Save answer** with it empty says "Type a value first."; type a town, save. The next question shows; the step count drops.
- [ ] Rate: "Per month" → saved. Compounding: "No compounding (simple interest)" → saved.
- [ ] Purity: "One purity for gold and one for silver"; type `22K` → "Type a purity for gold and for silver…"; type 91.6 and 80 → saved.
- [ ] **Item setup:** no line has a type or metal chosen, **except** a "tops" line, which shows Earrings marked **Suggested**. Choose types and metals for a few lines, press **Save item setup (N choices)**: those lines leave the table, your choices on the other lines stay.
- [ ] Choose "Create new type “…”" on one line, save: in the preview the item's type is that new name (created at import).
- [ ] **Possible duplicate people:** nothing chosen. Decide one line by hand. Then **Set the N undecided lines to: Same person** → a sheet lists the names it will merge → **Set to Same person**: the lines are filled but **not saved** (the count on the Save button changes). Change one line back to "Different people", then **Save decisions**.
- [ ] **Double tap**: press **Save decisions** twice quickly. DevTools Network shows **one** PATCH `/answers`; the buttons are disabled and "Updating…" shows while it runs.
- [ ] Answer everything; "No questions left." shows with **Go to preview**.

Repeat quickly with sample 4 (`4_messy_ledger_hindi.xlsx`, header on row 5): **8 steps, 37 decisions** before answers, including the duration question with "Periods of 15 days" first.

## 5. Preview

Sample 1 after the answers above: 18 row problems remain (9 weights missing or `00`, 4 rates of 0, 3 lost names, 2 lost addresses).

- [ ] Count tiles show Problems, Needs your check, Open questions, Items to place; "Fix, answer or exclude these before you import." The **Import** button at the bottom is disabled.
- [ ] Tabs Customers / Pledges / Items to place / Excluded with counts; filter **With problems** shows only rows with a badge.
- [ ] Paging: with more than 50 rows, "Page 1 of 2" and the arrows work.
- [ ] Open a pledge with a missing weight: the error shows under **Gross weight (g)**. Type a weight, **Save 1 change**: "Updating…", then the error is gone and the Problems count drops.
- [ ] **Edit, then reopen a row:** change a customer's name, save, close the sheet, reopen the same customer: the new name shows with "In the file: <old name>" under it.
- [ ] **A date in IST** (laptop clock on India time): open a pledge, pick the 1st of a month in the date picker, save. The pledge shows that same date (not the day before). After the import, the pledge detail page shows the same date.
- [ ] Row question (sample 4 or a heavy gold item): option buttons show, none pre-selected. "Yes, it is in grams" removes the question; "No, I will correct it" puts the cursor in the weight box.
- [ ] Exclude a pledge with a "lost name" (`?????`): the sheet explains what is excluded, then the row leaves the list and the Excluded tab count goes up. **Include again** on the Excluded tab brings it back.
- [ ] Exclude a customer: the sheet says "Their pledges in this file are excluded too." first.
- [ ] Exclude one item of a pledge that has two items: only that item goes. On a pledge with one item there is no item-exclude button (exclude the pledge).
- [ ] **Needs your check / Items to place** (if your file has a pledge number used by two customers in different towns): the pledge shows a **Needs your check** badge and the note in its sheet; an item with no name under that number is in **Items to place**; choose "Pledge from file row N" and **Put it in this pledge**: it leaves the tab.
- [ ] **Two tabs (CONFLICT):** open the same import in two tabs on Preview. Press Save on a change in tab A and, within a second, Save on another change in tab B. One tab shows "This import was changed somewhere else. The latest version is shown." and reloads; nothing is lost. (If both saves succeed one after the other, try again faster: it needs the two requests to overlap.)
- [ ] Fix or exclude every problem: the tiles go to 0, "Nothing is left to fix…", **Import** is enabled.

## 6. Import, a failure and Resume

- [ ] **Wi-Fi off mid-commit:** DevTools → Network → right-click → "Block request URL" with the pattern `*commit/chunk*`. Press **Import** → **Import** in "Import now?". The import starts, then after about 7 seconds (3 retries: 1 s, 2 s, 4 s) the panel says "No connection…" with **Continue import**. While it was retrying, reloading the tab asked "Leave site?".
- [ ] **Failure with a stored message:** while chunks are still blocked, go to Profile → item types and delete a custom item type that this import maps items to (create one beforehand, e.g. "Test Type", and map an Item setup line to it). Unblock the URL, press **Continue import**. The panel turns into "The import stopped" with: The item type "Test Type" was deleted. Re-create this item type, or undo the import. **Resume** and **Undo** are both offered.
- [ ] In **Your imports** the import shows **Stopped** with "Resume or undo" and **Undo**.
- [ ] Re-create "Test Type" in Profile, come back, press **Resume**: the progress bar runs to 100% and the summary shows.
- [ ] Leave the tab during a commit and come back: the page reads the import again; if it is still importing and this tab is not running it, **Continue import** is offered.

## 7. Summary and Undo

- [ ] Summary shows Customers created, Linked to your customers, Pledges, Items, Item types created, Rows left out, and the finish time. The numbers match the preview (customers minus linked, pledges, items).
- [ ] Customers and pledges appear in the app (customer list, pledge detail); the cash book shows **no** entries for them.
- [ ] Import a second file (e.g. sample 3) to the end. In **Your imports**, **Undo** shows only on that newest import, not the older one.
- [ ] **Undo** on the newest one: "Undo this import?" lists what will be removed. **Keep the import** closes without changes. **Undo import** → "Import undone" with the removed counts → **Close**: the import shows **Undone**, its customers are gone, and the older import now offers **Undo**.
- [ ] **Refused undo:** on the remaining import, open an imported pledge and record a part payment. Then **Undo**: refused with "This import can no longer be undone." and the reasons listed (a payment, and its cash book entry). Nothing is removed. (This import then stays on import-dev; that is fine there.)

## 7b. Discard

- [ ] In **Your imports**, **Discard** shows only on imports that say **Choose columns** or **In review**; never on Importing, Stopped, Imported or Undone.
- [ ] **From the list:** upload any sample, go back to `/import`, press **Discard** on it. A sheet "Discard this import?" shows the file name and "Its uploaded data and your answers are deleted. Nothing has been added to your customers or loans." **Keep the import** closes it with no change. Press **Discard** again → **Discard import**: the sheet closes, the toast "Import discarded." shows and the import is gone from the list. Your customers and loans are unchanged.
- [ ] **From the flow screen:** upload a sample, answer one question, then press **Discard** in the header (next to the status) → **Discard import**: the page goes back to **Your imports**, the toast "Import discarded." shows and the import is not listed. Opening its old URL says "This import was not found. It may have been discarded."
- [ ] **Double tap:** on **Discard import**, tap twice quickly: DevTools Network shows one DELETE.
- [ ] **Refused:** open the same In review import in two tabs. In tab A press **Import** and let it finish. In tab B press **Discard** → **Discard import**: the sheet says "This import can no longer be changed." with **Close**; closing it reads the import again (now Imported, no **Discard**).
- [ ] **Last page:** with more than 20 imports, discard the only import on the last page: the list steps back to the previous page instead of showing an empty page.
- [ ] Phone width: in the flow header, **Discard** sits beside the status badge under the file name and is easy to tap; the sheet's buttons are not hidden behind the bottom navigation.

## 8. Accounts

- [ ] **Sign out and in as another user** that is listed in `IMPORT_ENABLED_SHOP_IDS`: the **Import** entry shows for them (checked again for the new user), **Your imports** lists none of the first user's imports, and opening the first user's import URL says "This import was not found…".
- [ ] Sign in as a user that is **not** listed: no entry, `/import` is a 404.

## 9. Phone

- [ ] At 380 px wide nothing scrolls sideways; every button is easy to tap; tables are cards.
- [ ] **Keyboard over a sheet input** (a real phone if you can reach the dev server from it; Clerk's dev keys may only allow `localhost`, then note "not tested"): open a row sheet, tap the last text field: the field scrolls into view above the keyboard and you can type and save.
- [ ] The bottom **Import** bar sits above the bottom navigation and does not cover the last row.

## 10. When you are done

- [ ] Note anything odd in `docs/import-notes.md`.
- [ ] Discard leftover test imports that were not imported (**Discard** in **Your imports**). Imported ones stay on import-dev unless undone.
