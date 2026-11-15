# Import feature — notes

## Phase 6 needs: how the existing pledge route stores `pledgeDate`

Source: `app/api/customers/[customerId]/pledges/route.ts` (read, not changed).

- The new-pledge form sends `pledgeDate` as a **`YYYY-MM-DD` string** from a native date input (the page notes that `toISOString()` must not be used to build it, because that shifts the day).
- The route does **`const pledgeDateObj = new Date(pledgeDate)`** (line ~210) with no time of day, no timezone handling and no validation.
- `new Date("YYYY-MM-DD")` is **midnight UTC** of that date (`T00:00:00.000Z`). That value is written to `Pledge.pledgeDate`, a Prisma `DateTime` (Postgres `timestamp(3)`, which holds the UTC instant).
- The same `pledgeDateObj` is passed as `eventAt` to `recordCashEntries`. Midnight UTC is 05:30 on the same calendar day in IST, so the IST day of the stored value is always the day the owner picked. (Storing local midnight IST instead would be the previous UTC day and would break this.)
- `Pledge.createdAt` is **not** set by the route (database default `now()`). The import backdates it (spec §3).
- Items are created with `createdAt = Date.now() + index` (1 ms apart), taken once before the transaction.

**For the commit (Phase 6):** build the date exactly as the route does, `new Date(ymd)` from the normalized `YYYY-MM-DD` string, so imported pledges are stored identically to hand-entered ones. For the backdated `Pledge.createdAt`, use the same value, and give items `pledgeDate.getTime() + index` so they stay 1 ms apart and after/at the pledge time. (Open point for Phase 6: whether `createdAt` should be midnight UTC or a time of day; midnight UTC is the simplest and consistent with `pledgeDate`.)

## Phase 1 decisions and findings

- **exceljs's streaming reader is not used.** Probed on the samples and on exceljs-written files: (1) it returns date cells as serial numbers with no format, because `styles.xml` may come after the sheets in the zip; (2) it reports a wrong sheet name (`Sheet1`) when `workbook.xml` comes after the sheets; (3) it crashes with a TypeError on valid files from some producers (`this.model` undefined); (4) when a sheet precedes `workbook.xml` it spools that sheet to a **temp file on disk**. The brief (§14) says to prefer it. Instead the parser inspects the zip itself in pass 1 (every entry inflated under a cap equal to its declared size; rows, columns and cells counted from the sheet XML; sheet names read from `xl/workbook.xml`), then loads values with `workbook.xlsx.load`.
- **CSV needs no extra library.** exceljs's default CSV read converts dates (to a `Date` shifted by the timezone: `2026-04-03` came back as `2026-04-02T18:30:00Z` under IST), numbers (`1e3`, `12.50`) and drops leading zeros (`0098765`). Passing `{ map: v => v }` turns all conversion off. Confirmed by tests.
- **TypeScript target is below ES2020**, so BigInt literals (`10n`) do not compile. `lib/import/normalize/decimal.ts` uses `BigInt()` calls instead. `tsconfig.json` was not touched.
- Stray NUL bytes (sample 1) are stripped from CSV text: Postgres text cannot store them.
- A merged range keeps its value only in the top-left cell; `readSheet` also returns the ranges as `merges` (`{ top, left, bottom, right }`, 1-based, inclusive) for Phase 3 to fill down.
- **Note rows:** `extractTable` skips a row with exactly one non-empty cell that is text, not a number or a date. Only in tables of 3 or more columns (my addition: in a 2-column table a one-cell row could be real data).
- **Lost-in-export text:** `normalizeText` turns a value made only of `?` / U+FFFD into an error issue. Partial damage (`Ram??`) is not detected.
- **Two-digit years** pivot on the current UTC year: yy <= current yy is 20yy, otherwise 19yy (in 2026, 26 -> 2026, 27 -> 1927). `normalizeDate` takes an optional `now` so tests are fixed. `targetSchema` rejects dates before 1990, so a 19yy guess below 1990 becomes a visible error, not a silent import.

## Phase 3 decisions and findings (staging, `lib/import/stage/`)

Owner-confirmed rules are in `docs/import-feature.md` §3, §7, §8. Decisions made while building, not covered there:

- **Steps vs decisions.** `counts.steps` = open file-wide steps + row-level questions; `counts.decisions` = every line of every table + every plain question + every row question (`totalQuestions` is the same number). The two review tables count as one step each.
- **Customer answers are keyed by a stable anchor** (review fix): the first sheet row of the group the answer is about: `region:<row>`, `address:<row>` (FileAnswers.samePerson) and `customer:<row>` (FileAnswers.existingCustomers). No position suffix (`#2`) and no derived value is part of a key, so an answer stays with its rows when another answer splits a group (it follows the sub-group holding its anchor row, which is that sub-group's first row). On a merge, the merged group keeps the earliest anchor's answer; a later anchor's answer no longer applies and that group is asked again if needed.
- **"Different people" fills sub-groups in** (verification fix): a sub-group started by a partly blank row takes the values it was missing as rows join, and a row never joins a group holding a different non-blank value.
- **Invalid mobiles of linked customers are not counted** (verification fix): the INVALID_MOBILES step counts only customers that are not linked to an existing one, and is not asked when none remain. It keeps its place in the list.
- **"Needs your check" (owner rule, docs/import-feature.md §3):** when staging is unsure it never guesses and pre-selects nothing (§3: "never guesses and never pre-selects an answer"). `ImportIssue.kind` has a third value, `check`; a check is blocking like an error or a question but is cleared by answering the step it belongs to, so it is counted in `counts.needsCheck` and not in `steps` or `decisions`. **Phase 4/5 must treat `check` as blocking.** The "Same person" pre-selection (`suggestion` / `evidence` on a Possible-duplicate-people line) is removed.
- **Same name, same pledge number, different town/address/mobile** (one-row-per-item files): the line has no suggestion. Each pledge that holds such rows gets one check ("Same name and same pledge number A-101 but a different town. Check whether this is the same person.") and no "used by two customers" error while the line is open. Customers are not merged by it: different towns stay separate customers until the owner answers the line ("Same person" merges all rows of the name on the line, so it is the owner's explicit word; "Different people" splits and the error appears as before). Within the open line, the customers' rows that share a number are held in one pledge provisionally. For address and mobile only two different non-blank values count (a blank mobile is not "different"); for a town a blank counts, because the rows are separate customers.
- **Pledge number owned by two customers, row names none** (owner-approved): the item is in `StageResult.unplacedItems` (row, pledge number, item data, issues), in no pledge, and is never registered under the number, so no later row can join it (a later customer's reuse gets its own "used by two customers" error). It is validated like any item, so its required-field errors show beside "Pledge number X belongs to two customers. Choose which pledge this item belongs to." A blank row directly under it is another unplaced item. `counts.pledges` counts real pledges only, `counts.items` the items inside them, `counts.unplacedItems` the rest; their errors are in `counts.errors`. **Phase 4/5:** the staged data model needs a place for these (they are not pledges), and the preview needs a way to put one into a pledge or fix its row; Phase 6 must not import them until placed.
- **A region taken from the file's addresses never splits a name** (review fix). With no region column, rows of one name are told apart only by address and mobile (the "address" / "mobile" line), whatever the region answer is (`ONE`, `FROM_ADDRESS`, `FULL_ADDRESS`). Only a region column in the file can produce a "region" line. Tested for all three modes.
- **An entirely empty mapped column counts as not mapped** (review fix) for every field with a file-wide fallback (`FIELDS_WITH_FALLBACK` in `lib/import/stage/columns.ts`): region, address, pledge number (one-row-per-item grouping), interest rate, compounding period, allow-compounding, duration, item type, item name, metal, gross weight, net weight, purity. Name, mobile, dates, amounts, status, sale price, remark, quantity, photos, gender and Aadhaar have no file-wide fallback question and are unchanged. A column with at least one value is mapped even if every value is invalid (row errors, not a file-wide question). Blank or 0 duration = not recorded. A duplicate pledge number in a one-row-per-pledge file is an error on the later row.
- **Unknown weight-unit word** is asked once per word. Tola is one question per file (`answers.tola`).
- **Still row-level, no answer path yet (Phase 4):** heavy gold item, ambiguous purity cell, two different mobiles in one cell.
- **Synonym list** lives in `lib/import/stage/itemType.ts`; hasli, kada, tops and mangalsutra are merged across scripts but not mapped to a default catalogue type (they are asked, once, in the Item setup table).
- `StageResult` is client-safe; Phase 4 loads `itemTypes` (defaults + the shop's own) and `existingCustomers` (not deleted) and persists the output as `ImportRow`s.

### Blocking: `getImportBlockers` (Phases 4-6 must use it)

`getImportBlockers(result)` in `lib/import/stage/blockers.ts` returns `{ blocked, errors, checks, openSteps, unplacedItems }`. It is the only definition of "the import cannot continue": **Phases 4, 5 and 6 must call it and must not re-derive it** from `counts` or from issue kinds. Blocking are: `error` issues, `check` issues ("Needs your check"), open file-wide questions, open review-table lines and row questions (together `openSteps`), and unplaced items. Anything new that must block is added in that one function.

**Issues are only valid straight after a fresh `stageImport` run.** Never store issues (or the blocker numbers) and read them later; after any answer, edit or exclusion, re-run `stageImport` and read the new result. A stored `check` would outlive the line it belongs to (the issue schema accepts `check`, so nothing would reject it).

## Known edge cases (Phase 3, accepted)

Found in the verification reviews; none changes a confirmed number. Phase 4/5 should not be surprised by them.

- **A mobile conflict gets no check on an address line.** When both addresses and mobiles differ within a name, only address conflicts are looked for (`splitName`). Ramesh on A-101 with 9876543210, Ramesh on A-101 with 9876543211 (same address) and Ramesh on A-102 at another address: the line is open (so the import is blocked) but A-101 carries no "Needs your check".
- **Conflicts inside one town are marked only after the town line is answered.** Ramesh in Khargone on A-101 at two addresses, plus Ramesh in Sanawad on A-105: no check on A-101 until the town line is answered; then the address line and its check appear as a second round.
- **A blank town is asked although both answers give the same result.** Ramesh in Khargone and Ramesh with no town on A-101: while open there are two customers, a "region is required" error and a check; "Same person" and "Different people" both end with one customer and no error (a blank value never forms its own customer).
- **The check can hide a pledge-number length error.** The check sits on field `pledgeRef`, and validation skips a field that already has an issue. A 122-character pledge number shared across two towns shows only the check; "At most 100 characters" appears after "Same person".
- **An unplaced row's date and amount are not kept in `raw`.** `raw` of an unplaced item holds only the item fields, so a preview cannot show the date and amount that would help the owner place it.
- **One answer per name (three-town limitation).** A name written in three towns is one line with one answer: "Same person" merges all three. Merging only two of them needs a manual edit after import staging (Phase 5), not a second answer.
- **The check sits on the pledge only,** not on the customer rows or the item rows. A preview that filters customers or items by "needs check" misses it; look at the pledge.
- **`counts.needsCheck` counts checks, i.e. pledges, not rows or people.** Two rows in two towns on A-101 count as 1, and so does a three-town line. A summary like "N rows need your check" built from it under-counts.

## Found, not fixed

- `app/api/customers/[customerId]/pledges/route.ts` accepts any `pledgeDate` string (already listed in CLAUDE.md "Known gaps"). The import validates dates itself (`targetSchema.ts`: real calendar date, 1990-01-01 to tomorrow).
