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
- **Row-level questions** (heavy gold item, ambiguous purity cell, two different mobiles in one cell) have an answer path since Phase 4: `POST /api/import/[id]/rows/answer`.
- **Synonym list** lives in `lib/import/stage/itemType.ts`; hasli, kada, tops and mangalsutra are merged across scripts but not mapped to a default catalogue type (they are asked, once, in the Item setup table).
- `StageResult` is client-safe; Phase 4 loads `itemTypes` (defaults + the shop's own) and `existingCustomers` (not deleted) and persists the output as `ImportRow`s.

### Blocking: `getImportBlockers` (Phases 4-6 must use it)

`getImportBlockers(result)` in `lib/import/stage/blockers.ts` returns `{ blocked, errors, checks, openSteps, unplacedItems }`. It is the only definition of "the import cannot continue": **Phases 4, 5 and 6 must call it and must not re-derive it** from `counts` or from issue kinds. Blocking are: `error` issues, `check` issues ("Needs your check"), open file-wide questions, open review-table lines and row questions (together `openSteps`), and unplaced items. Anything new that must block is added in that one function.

**Issues are only valid straight after a fresh `stageImport` run.** Never store issues (or the blocker numbers) and read them later; after any answer, edit or exclusion, re-run `stageImport` and read the new result. A stored `check` would outlive the line it belongs to (the issue schema accepts `check`, so nothing would reject it).

## Phase 4 decisions and findings (API routes, `lib/import/review/`, `app/api/import/`)

Owner decisions are in `docs/import-feature.md` §3 (upload, retention, daily limits, discard, excluding, mapping change, tops). Decisions made while building:

**Routes.** `POST /api/import` (upload), `GET` / `DELETE /api/import/[id]` (read, discard), `POST` / `PUT /api/import/[id]/mapping` (propose, confirm), `PATCH .../answers`, `PATCH .../rows` (edit), `POST .../rows/exclude`, `POST .../rows/answer`, `POST .../rows/place`. Every handler starts with `requireImportAccess()`; every query is in `lib/import/review/store.ts` and scoped `{ id, userId }` (rows under an import also carry `import: { userId }`). Another shop's import, a discarded import and an id that is not a uuid are all the same 404.

**Storage.**
- `import_sources`: the parsed sheet as one JSON value (1:1 with the import). The file is never stored.
- `imports.staged`: `{ source, stage }`. `source` = headers, header row number, row count, skipped rows (what the read route may show of the sheet); `stage` = the file-level output of the latest run (layout, open questions, notices, counts, `getImportBlockers` result, new item types, excluded-row count), null until the mapping is confirmed.
- `import_rows`: one row per staged customer, pledge, item (`kind ITEM`, linked by `pledgeRef`) and unplaced item (`kind UNPLACED_ITEM`). `data` is an envelope `{ rowRef, rowNumbers, values, link?, notice?, candidates? }`; **Phase 6 reads the target-schema values from `data.values`**. `problemCount` on a pledge includes its items' issues.
- `import_row_changes`: the owner's row decisions, unique on (import, sheet row, kind, field): `EDIT` (value text or null), `ANSWER`, `EXCLUDE` (`"ROW"` / `"ITEM"`), `PLACE` (first sheet row of the target pledge).
- `ImportRow.excluded` (Phase 0) is not used: an excluded row is not staged at all, so it has no `import_rows` row. Excluded rows are served from the parsed sheet (`GET ...?kind=EXCLUDED`, paged: sheet row number + that row's file values).

**Re-stage rule.** Every change (confirm mapping, answer, edit, exclude/include, row answer, placement) ends in one fresh `stageImport` run and one transaction (`saveStage`) that replaces `staged.stage` and every `import_rows` row together. The transaction first does a compare-and-set on `imports.revision` (`updateMany where { id, userId, revision }`): a concurrent change gets 409 `CONFLICT` instead of overwriting. Timeout `STAGE_TX = { timeout: 15 s, maxWait: 5 s }`; a timeout rolls back (the previous staged result stays whole) and the route answers 503 `STAGE_TIMEOUT`. The read route does not re-stage; it reads what the last change stored. **Phase 6 must re-stage at commit start** (the shop's customers and item types may have changed since).

**Row changes are inputs of the staging engine** (`StageInput.rowChanges`; with none, the engine behaves exactly as in Phase 3):
- *Edits* replace the cell for (sheet row, field) and are normalized, grouped and validated like file values. `raw` keeps the file's value. An edited value is in the app's own units: grams (whatever the column header says), percent per year (whatever the rate unit answer is), months for the duration. For a field with no column, the edited row uses its edit and every other row the file-wide answer.
- File-wide facts (date order, rate unit, the 1, 2, 3 counter, small day counts) are read from the file only, so one edit never changes how other rows are read. An edited region on a file with no region column never opens a "same person?" line.
- An edit of a customer is written to all of that customer's sheet rows; an edit of a pledge to the row its values are read from plus its rows that already hold a value in that column (never to a blank continuation row, which would stop being one); an edit of an item to its row. An edit removes a row answer on the same field.
- *Exclusions* are sheet rows. Scope `ROW`: the row stages no customer and no pledge. Scope `ITEM`: only the row's item is dropped (one item of a pledge with several; the last item is refused with `LAST_ITEM`, exclude the pledge). Excluded rows stay in the table, so "the row above" never shifts: a blank continuation row under an excluded row does not join the pledge above it; it becomes a pledge with no customer, i.e. a visible error the owner fixes or excludes.
- *Placements*: an unplaced item joins the chosen pledge only while that pledge is one of its candidates (`StagedUnplacedItem.candidates`, the pledges that carry its pledge number); a blank row under it follows it.
- *Row answers*: heavy gold item `"GRAMS"` (the "No, I will correct it" option is an edit, not an answer); ambiguous purity `karat` / `fineness` / `percent`; two mobiles in one cell is stored as an edit of the mobile (only one of the offered numbers is accepted). When the two numbers sit next to the name (no mobile column) the name is cleaned too.

**Mapping.** Proposal order: the shop's latest confirmed mapping with the same `headerSignature` (`CACHE`, columns re-named to this file's header spelling) → one AI call (`AI`) → `MANUAL` with a reason code (`AI_LIMIT`, `NOT_CONFIGURED`, provider reasons). One AI attempt per import (`aiCalledAt`), reserved inside the daily limit before the call; a failed attempt counts. Asking again returns the stored proposal. The confirm body is `{ layout, fields: { field: column | null } }`; a column that is not a header → 400 `UNKNOWN_COLUMN`; no name column → 400 `NAME_REQUIRED`. A confirmed mapping is stored with confidence 1 and no questions. The answers cleared by a changed mapping are `COLUMN_VALUE_ANSWERS` in `lib/import/review/schemas.ts`.

**Limits.** Counted from `imports` inside a transaction that locks the shop's `users` row (`FOR UPDATE`), per IST calendar day: 10 uploads (`createdAt`; a discarded import still counts; over → 429 `UPLOAD_LIMIT`), 5 AI calls (`aiCalledAt`; over → manual mapping, 200). A sheet-list reply (several sheets, none chosen) stores nothing and is not counted.

**Upload.** 413 on a declared `Content-Length` above 4 MB + 64 KB (multipart framing) before the body is read, and again on the file's actual bytes. Parse errors → 422 with the parser's code and fixed message. No data rows → 422 `NO_DATA_ROWS`.

**Tops.** `suggestType` now suggests Earrings for tops / टॉप्स (`SUGGESTED_AS` in `lib/import/stage/itemType.ts`). The fixture answers of samples 1 and 4 accept suggestions, so their new-item-type counts dropped by one (7 → 6, 8 → 7): tops is mapped to Earrings instead of created.

**List.** `GET /api/import?page&pageSize` (default 20, max 100): this shop's imports, newest first (`createdAt desc, id desc`), DISCARDED excluded. Each entry is `id, status, fileName, createdAt, lastActivityAt, counts, blockers` (`counts` and `blockers` are the number blocks of the latest staging run, null before the mapping is confirmed). No staged data and no cell value: `staged` is read only to pick those two blocks.

**Not built in Phase 4 (for later phases):** the retention cleanup job (Phase 7). A commit rate limit was decided against in Phase 6.

**Insert strategy (measured, switched).** Saving 5,500 staged rows with six `createMany` calls in the transaction took 3.7 s in isolation (11.3 s inside the full DB test); one parameterized `INSERT ... SELECT FROM jsonb_to_recordset($json)` took 1.1 s. `saveStage` uses the single statement (chunks of 6,000 rows; the rows travel as one JSON parameter, never as SQL text).

**Measured, 2,000 sheet rows -> 5,500 staged rows, import-dev, from a laptop** (`IMPORT_DB_TESTS=1 npx vitest run tests/import/import.db.test.ts`; timings vary run to run):

| Step | Before the switch | After |
|---|---|---|
| save transaction (limit 15,000 ms) | 11,292 ms | 1,092 ms |
| one staging run (CPU) | 138 ms | 116 ms |
| load sheet + changes + shop context | 8,574 ms | 8,088 ms |
| one row edit, whole request | 12,781 ms | 11,606 ms |
| confirm mapping, whole request | 20,569 ms | 9,851 ms |
| upload (parse + store sheet) | 3,903 ms | 3,680 ms |

The load step is not the code: a database round trip is about 80 ms here, but any download from import-dev to this laptop runs at roughly 300 KB/s plus about 1 s (a raw 300 KB text read takes 1.5 s; Prisma JSON parsing of the sheet is 43 ms). Production functions run in `sin1`, next to the database (`vercel.json`), where `CLAUDE.md` measures about 2 ms per trip, so this step should shrink to a few round trips there. Not measured from `sin1`. If it is still slow there, the fix is to store the parsed sheet gzip-compressed (about 10x smaller), which needs a column change and is not done.

## Phase 6 decisions and findings (commit, resume, undo; `lib/import/commit/`, `app/api/import/[importId]/commit|undo`)

Owner decisions are in `docs/import-feature.md` §3 (released / sold pledges, staged data after commit, undo, undo baseline, deleting an imported pledge, no commit limit). Decisions made while building:

**Routes** (all `maxDuration = 60`, all start with `requireImportAccess()`, no request body):
- `POST /api/import/[id]/commit`: start. Re-stages with the shop's customers and item types as they are now. Blocked → the fresh result is saved (the owner sees the new problems) and the reply is 409 `BLOCKED` with the blocker numbers. Nothing to import → 409 `NOTHING_TO_IMPORT`. Else, in one transaction: lock the `users` row, another import of the shop is `COMMITTING` → 409 `COMMIT_IN_PROGRESS`, another is `FAILED` → 409 `OTHER_IMPORT_FAILED`, an undo ended since the re-stage began (the shop's count of `UNDONE` imports changed) → 409 `CONFLICT`, then the re-stage and `IN_REVIEW → COMMITTING` as one compare-and-set on `revision` (a second start → 409). `saveStage` was split: its body is now `writeStage(tx, …, { from, to })`, shared by both.
- `POST …/commit/chunk`: the next chunk. Locks the import row (`FOR UPDATE`), so two clicks are serialized and the second finds its rows already recorded. Replies `{ status, done, progress }`; the last one carries `counts`. A chunk that finds the import already `COMMITTED` (a second click, another tab) answers the same: `done`, the saved `counts`, and progress derived from them (the staged rows are gone by then). It also continues a commit whose browser tab was closed (the import is still `COMMITTING`).
- `POST …/commit/resume`: `FAILED → COMMITTING` under the same lock and one-commit rule.
- `POST …/undo`: from `COMMITTED` or `FAILED`.
- While `COMMITTING`, `FAILED`, `COMMITTED` or `UNDONE`, every staging route answers 409 (no code change was needed: they all require `IN_REVIEW` or an open status).

**A chunk** is one transaction (`COMMIT_TX`: 30 s) of a fixed number of statements, whatever its size: `createMany` for customers, pledges, items, audits and records with ids generated up front, then one `UPDATE` that sets the fingerprints. Order inside: approved new item types (once; a label that meanwhile exists is recorded `LINKED`) → the next pledges without a `PLEDGE` record, by sheet row → their customers → when no pledge is left, customers that have none (customers-only files) → when nothing is left, finish in the same transaction. Records use the staged row's id as `importRowId`; item types use `type:<label>`.

**What is written** (`lib/import/commit/build.ts`, pure): every value goes through `CustomerImportSchema` / `PledgeImportSchema` again (strict) and each field is named; nothing is spread.
- `pledgeDate = new Date("YYYY-MM-DD")` (midnight UTC, as the pledge route); `Pledge.createdAt` = the same; items `+ index` ms. Release date the same way.
- Item `netWeightOfMetal = Decimal(metalContent(net, purity).toFixed(3))`; pledge net weights are Decimal sums of those per metal. `calculationVersion = CALCULATION_VERSION`.
- Item type: the catalogue's own spelling of the label (compared with `labelKey` of `lib/import/stage/itemType.ts`, the one comparison staging also uses: trim, NFC, inner spaces collapsed, lower case); a label that is no longer in the catalogue fails the chunk (`ITEM_TYPE_GONE`), and `Import.error` names it: "The item type "<label>" was deleted. Re-create this item type, or undo the import." With several missing, one message names them all, in sheet order, including those only later chunks need. The labels are in that stored message only, never in a log or a reply. **Owner decision (Phase 6 review):** a type the import created and the owner then deleted is never re-created; if the owner re-creates the label (any case, spacing or Unicode form), the next chunk points the `ITEM_TYPE` record at that type as `LINKED`, so undo leaves it alone.
- `allowCompounding` absent → `true` (route and column default). A staged `durationMonths` is stored as given.
- `RELEASED`: status + release date. `SOLD`: sale price (+ release date if the file has one). `totalInterest`, `receivableAmount` and the `last*` columns are left empty.
- A created customer's `createdAt` = their earliest imported pledge date; a customer with no pledge (customers-only file) keeps `now`. A linked customer is checked (exists, this shop, not deleted), held while the chunk runs, and never written.
- The `IMPORTED` audit row: principal, rate, compounding, version, net weights, duration and release date if any; prices, market value, LTV, interest and receivable null. Its own `createdAt` is the real import time (not backdated).
- No `CashEntry`, no `Transaction`.

**Failure.** A chunk that throws rolls back whole; the service then sets `FAILED` with a fixed message per code (`LINKED_CUSTOMER_GONE` with the file row, `ITEM_TYPE_GONE` with the labels, `ROW_INVALID`, `TIMEOUT`, `BUSY`, `UNEXPECTED`) and answers 500 `COMMIT_FAILED` with that code. A chunk first checks and holds (`FOR KEY SHARE`) the customers it did not just write: the linked ones and those earlier chunks created. The lock holds a customer against deletion (a `DELETE`) only, not against a soft delete: an `UPDATE` that sets `deletedAt` is not blocked by it. Nothing in the app writes `Customer.deletedAt` today. One that is gone (or soft-deleted when checked) stops it with "A customer this import links to (file row N) was deleted. Undo this import, then import the file again." (never the name, and never "try again"). A foreign-key failure (`P2003`) is the backstop and maps to the same code, without a row. The log line has the code and the error class name only.

**Deadlocks** (`lib/import/commit/deadlock.ts`). A chunk or an undo that Postgres cancels with 40P01 has written nothing and is run again, up to 3 times, after a random wait of 50–500 ms. After that a chunk marks the import `FAILED` (`BUSY`: "Other changes were being saved at the same time, so the import stopped. Nothing was lost. Resume to continue.") and an undo answers 503 `UNDO_BUSY` ("Other changes were being saved at the same time. Nothing was removed. Try the undo again."). Through Prisma 7.8 and the Neon adapter a 40P01 is a `DriverAdapterError` (`cause.originalCode`) from a model call and a `P2010` (`meta.driverAdapterError.cause.originalCode`) from a raw query; a DB test provokes a real one.

**Finish.** `COMMITTED`, `committedAt`, `counts` = `{ customersCreated, customersLinked, pledges, items, itemTypesCreated, rowsExcluded }`. Deleted in the same transaction: `import_rows`, `import_row_changes`, `import_sources`; `fileAnswers` is cleared. `staged` keeps the numbers of the last run (for the list) with `openQuestions` and `notices` emptied. The mapping and header signature stay (mapping cache).

**Undo** (`undoImport`). Refused with 409 `UNDO_BLOCKED` and `reasons: [{ code, count, message }]`:

| Code | Check |
|---|---|
| `HAS_PAYMENTS` | a `Transaction` on a created pledge |
| `HAS_CASH_ENTRIES` | a `CashEntry` on a created pledge or created customer |
| `PLEDGE_CLOSED` | an audit row other than `IMPORTED` |
| `HAS_INVENTORY` | an `InventoryItem` sourced from a created pledge |
| `PLEDGE_CHANGED` | the pledge's fingerprint differs, or it no longer equals its one `IMPORTED` audit row |
| `CUSTOMER_CHANGED` | a created customer's fingerprint differs |
| `CUSTOMER_HAS_OTHER_PLEDGES` | a created customer has a pledge this import did not create |

**Which import** (owner decision, Phase 6 second review): 409 `OTHER_IMPORT_IN_PROGRESS` while another import is `COMMITTING` or `FAILED` (checked first), 409 `NOT_LATEST_IMPORT` when a newer import has written anything. "Newer" compares the first `ImportedRecord` of each import: with one commit at a time and no start while another import is `FAILED`, the order of first records is the order of commit starts, so no start time is stored. A `LINKED` record counts as written (a customers-only import that only linked the older import's customer keeps that customer). An import with no record compares as null, so a `FAILED` import that wrote nothing can be undone.

**Locks, before any check** (Phase 6 review): the shop's `users` row (`lockUser`, `FOR NO KEY UPDATE`, the same lock as upload, commit start and resume; why not `FOR UPDATE`: docs/import-feature.md §10), then the import row, then the created pledges that still exist (`FOR UPDATE`, id order `COLLATE "C"`), then the created customers (same). Without the customer lock, a pledge inserted for a created customer after the checks was deleted with it (cascade), and a customer edit in that window was lost. With it, a request that arrives while undo runs (a new pledge, a cash entry, a customer edit, pin or portal block) waits for undo, and then **gets a generic error and has written nothing**: the pledge route answers 500 "Server Error" with no pledge, item or cash entry (its pledge insert is the statement that waits, so the cash entry is never reached), the customer edit 404 "Customer not found", pin and portal block 500 "Server Error". Nothing the owner had saved is lost, but the owner sees an error and must not retry on a customer that no longer exists. A request that wrote before undo started, but has not committed, makes undo wait before its first check; undo then sees the write and is refused. Another import's chunk can no longer race undo: undo is refused while another import is `COMMITTING`.

**How the race tests prove it** (`tests/import/commit.db.test.ts`, "Undo racing another request"). Each runs the app's real route (pledge create, customer edit, pin, portal block) while undo is paused, once right after the "customer values" check and once after the last check. Undo goes on only once Postgres reports the route as blocked by undo's session (`pg_blocking_pids`); if it is not blocked within 4 s, the test fails, so a slow network cannot make it pass. The uncommitted-first tests hold the real pledge route open after its pledge insert (by holding its cash-entry call), and the single-statement writes in an open transaction; undo must be blocked by them with no check run yet. Mutation check (Phase 6 second review, not committed): with the customer lock removed all 8 race tests fail; with the lock moved to just before the last check all 8 fail again. Pledges before customers matches the release / sale / payment paths, which lock a pledge and then reach its customer through a foreign key. Every statement carries the shop's id; the created ids are read through the import's own row (`imports."userId"`).

Then: `IMPORTED` audits → the created pledges (items and alerts cascade) → created customers → created item types that no pledge item or inventory item of the shop still uses, labels compared with `labelKey` as in staging and the commit (an item written "nath set" keeps "Nath Set"; `itemTypesKept` counts the ones left). Linked customers and linked types are never touched. A pledge the owner already deleted matches nothing and is skipped. A `FAILED` import's staged data is deleted too. Records stay; status `UNDONE`.

**Fingerprint: computed by Postgres, not in JS** (`lib/import/commit/fingerprintSql.ts`; changed while building). SHA-256 over a `jsonb_build_array` of the owner-editable values: customer = name, region, address, mobile, gender, Aadhaar, remark, both photo links, pinned, portal-blocked, deletedAt; pledge = customer id, dates, amount, rate, compounding, status, sale price, duration, remark, photo, net weights, interest, receivable, and its items in `createdAt` order. Blank and missing text are the same. Not hashed: `updatedAt`, `viewToken`, the five `last*` columns. The same SQL expression is used at commit (an `UPDATE` after the inserts) and at undo (a `count … WHERE fingerprint IS DISTINCT FROM <expression>`), so the two cannot disagree on number or date formats, and undo downloads no row. First version compared in JS and loaded every pledge: undoing 2,000 pledges from a laptop ran past the 30 s transaction limit.

**Background writers of pledges and customers (checked, so undo ignores them):**
- `app/api/cron/evaluate-risk`: raw `UPDATE "pledges"` of `lastAmountOwed`, `lastMarketValue`, `lastCalculatedLtv`, `lastRiskTier`, `lastEvaluatedAt` on ACTIVE pledges (does not touch `updatedAt`); inserts `PledgeAlert` rows; upserts `FinancialSnapshot`.
- `app/api/cron/update-prices`: `MetalPrice` / `ExchangeRate` only. Webhooks: `User` only.
- Nothing in the background writes `customers`. `scripts/*` are run by hand.

**Measured on import-dev, from a laptop** (`IMPORT_DB_TESTS=1 npx vitest run tests/import/commit.db.test.ts`; a round trip is ~80 ms here, ~2 ms from `sin1`):

| Step | Time |
|---|---|
| start (re-stage 2,000 rows + save) | 5.8 s |
| one chunk of 200 pledges with their customers | 5.2 – 7.9 s (10 chunks for 2,000 pledges) |
| whole commit, 2,000 pledges / 1,500 customers | 67 s over 11 requests |
| undo of all 2,000 | 2.6 s (12 statements, 75 – 350 ms each) |

`PLEDGES_PER_CHUNK = 200`: the slowest chunk is 7.9 s against a 30 s transaction limit and a 60 s function limit. A chunk is the same ~12 statements at any size; most of the time here is uploading the rows at laptop speed. Not measured from `sin1`.

**Tests.** `tests/import/commitBuild.test.ts` (pure, also under `TZ=Asia/Kolkata`), `tests/import/api/commit.test.ts` (mocked: states, one commit per shop, staging frozen), guard states and cross-tenant denial of the four routes in `tests/import/api/access.test.ts` (they are in `ROUTES_WITH_ID`), and `tests/import/commit.db.test.ts` (import-dev). The risk-job test runs the real `evaluate-risk` route, which works on the whole book: it also refreshes the cached risk columns, alerts and snapshots of the other pledges on import-dev, as its nightly run does.

### A RELEASED pledge with no RELEASED audit row (read-only check; nothing changed)

Imported released pledges have `status = RELEASED`, a release date, and no interest, receivable or `RELEASED` audit. Nothing crashes: every reader either falls back to the pledge row or treats the figures as null / 0. Checked by reading the code, and the DB test calls the pledge detail route, the Released report and the financial summary for such a pledge (all 200).

| Where | What happens |
|---|---|
| Pledge detail (`GET …/pledges/[pledgeId]`, page and `PledgeDetailMobile`) | `closingAudit` is null; the page falls back to the pledge row. Closed date is shown; settled amount and interest show as empty; market value, LTV and prices at release are empty. |
| Release page, closed card | Release date is shown. ~~"Receivable" shows ₹0~~ Fixed in `f311092`: "—" and "Imported — no release details". |
| Sell page, RELEASED card | ~~Same ₹0~~ Fixed in `f311092`, same as the release page. |
| Reports → Released tab and its xlsx / PDF export | The pledge **is listed** (the tab filters on status + `releaseDate`). ~~Interest 0, receivable = loan, in rows and totals~~ Fixed in `f311092`: "—" for both, the status reads "Imported — no release details", and the row is left out of the interest and receivable totals (the loan total keeps it). |
| Customer page (`app/(CustomersDetails)/customers/[customerId]/page.tsx`) | Re-checked in the Phase 6 review: no ₹0, no crash. The pledge list shows loan, dates and status only. "Repaid" sums the loans of `RELEASED` pledges, so an imported released loan counts as repaid. See the `SOLD` paragraph below for "Outstanding". |
| Reports summary strip | Counted as a released pledge. |
| Customer financial summary | Counted in `released`. **Not in** lifetime interest earned or the settlements list (both read `RELEASED` audits). |
| Dashboard monthly performance | Counted in "pledges released" for its release month (if within 12 months). **Not in** amount received or interest received (audit-based). |
| Customer portal (`/view/[token]`) | Shown greyed as released, interest 0, not in the total due. |
| Risk job, LTV page, Active report | Not included (they read open pledges only). |
| Pledge delete | Refused (released). Undo removes it. |

An imported `SOLD` pledge has a sale price, no `SOLD` audit and no inventory item. ~~The release / sell pages' closed card showed the whole sale price as "cash paid to customer"~~ Fixed in `f311092`: the card shows "Sale Price" and "Imported — no release details", with no cash paid and no loss note. It appears in no inventory list and no sales figure.

**Re-checked in the Phase 6 review (read-only, nothing changed).** An imported `RELEASED` or `SOLD` pledge (`receivableAmount` null, no closing audit) on the three screens. None crashes and none shows ₹0. Two show a misleading amount:

| Where | What happens |
|---|---|
| Customer portal, `app/view/[token]/page.tsx:146-156` and `:174-181` | **Misleading, and seen by the customer.** Every pledge that is not `RELEASED` gets live interest from its pledge date to today, and is added to the headline "Total due" (`:225`). Its card (`:331-355`) shows "Loan Amount", "Interest Till Date" and "Total Due". An imported `SOLD` pledge from years ago therefore shows years of interest as still owed. Imported `RELEASED`: "This pledge has been settled.", not in the total (correct). Not specific to imports (a pledge sold to inventory in the app is shown the same way), but an import can bring many old `SOLD` pledges at once. |
| Customer page, `app/(CustomersDetails)/customers/[customerId]/page.tsx:336-339`, shown at `:704-709` | **Misleading.** "Outstanding" = total loan − loans of `RELEASED` pledges, so every `SOLD` pledge's loan counts as outstanding, as if the customer still owed it. Same for pledges sold in the app. |
| Financial summary, `app/api/customers/[customerId]/financial-summary/route.ts:150-173`, `:378-396`; page `…/financial-summary/page.tsx:776-835` | Correct, if sparse. The "Sold to shop" table lists an imported `SOLD` pledge with "—" for closed on, amount owed, acquisition cost, cash to customer, net position and status (it has no inventory item); the sale price from the file is not shown. Imported `RELEASED` pledges count in "released" but not in settlements, interest earned or principal settled (audit-based), and the page notes the gap (`settlementGap`, `:405`). `SOLD` pledges stay out of the risk pipeline (`status: { not: "SOLD" }`, route `:189`). |

## Phase 5 decisions and findings (screens, `components/import/`, `lib/import/ui/`, `app/(UserDetails)/import/`)

Owner decisions taken in the Phase 5 session: per-shop enablement by a Clerk-id allowlist (`IMPORT_ENABLED_SHOP_IDS`, `*` = every shop, empty or missing = none, invalid entries ignored, master switch wins); a samples route (unmasked, 3 values, first 50 rows); the read route's `error` / `commitCounts` / `committedAt` and the list's `undoable`; the nav entry through `GET /api/import/enabled` and a hook (exact diff to `navConfig.ts`, `AppShell.tsx`, `MoreSheet.tsx` approved), cached per Clerk user; the duplicate-people bulk action (only undecided same/different lines, "Same person" confirmed with the names); `server-only` as a direct dependency with a vitest alias; the mapping race fixed on the server. Texts: `docs/import-ui-texts.md`. Manual check: `docs/import-manual-test.md`.

Decisions made while building:

**Server**
- A valid allowlist entry matches `/^user_[A-Za-z0-9]{10,64}$/`. The check sits in `resolveImportUser` right after `auth()` (kind `not_enabled` → the guard's 404), before any DB read. `lib/import/pageAccess.ts` does the same check (no DB) for the page layout and the enabled route.
- **Mapping race.** While this import's AI attempt is reserved (`aiCalledAt` set) and no proposal is stored, `POST mapping` answers 409 `MAPPING_IN_PROGRESS` and stores nothing. A reservation older than **90 s** (`AI_IN_FLIGHT_MS`, longer than any function lives) belongs to a request that died: manual mapping with reason `TIMEOUT`, never a second AI call. The check comes before the cache lookup.
- The read route also returns **`undoable`** (same rule as the list, computed only for COMMITTED / FAILED): the stopped-import panel and the summary need it for their own import. `lib/import/review/undoable.ts` mirrors undo's "which import" SQL in JS from two queries (the shop's live imports; the first `ImportedRecord` time per import, `groupBy`). Undo itself is unchanged and re-checks everything.
- Samples: a cell becomes text as stored (numbers as written, `YYYY-MM-DD` dates, `TRUE`/`FALSE`), trimmed; blanks skipped; distinct per column.
- **Option labels** moved to `lib/import/stage/options.ts` (no imports, client-safe); the stage files import and re-export them. No label changed (the stage tests still pass). The screens match answers to these exact strings.
- **`import "server-only"`** on every import module that reaches Prisma, Clerk, `next/server`, env secrets, the network or exceljs: `auth`, `guard`, `featureFlag`, `pageAccess`, `subscription`, `parse`, `ai/{index,provider,mapColumns,prompt,headerSignature}`, `review/{http,store,service,restage,changes}`, `commit/*`. Pure modules stay unmarked (`types`, `targetSchema`, `ai/fields`, `ai/mappingSchema`, `review/schemas`, `review/limits`, `review/undoable`, `stage/*`, `normalize/*`). Proven both ways: `npm run build` passes, and a probe that imported `review/store` into a client component failed the build ("You're importing a module that depends on server-only"); reverted. `tests/import/ui/clientBoundary.test.ts` walks `lib/import/ui`'s runtime imports in `npm test`. The mapping eval now runs with `npx tsx --conditions=react-server lib/import/ai/runMappingEval.ts` (usage comment updated; `--rescore` checked, output unchanged).

**Screens**
- Route `/import` (list + upload) and `/import/[importId]` (the flow). The layout is a server component: `notFound()` unless enabled for the signed-in shop. Pages are wrapped in `SubscriptionGuard`; the API's 402 is shown as a message.
- The step comes from the status; `?step=` is honoured only when the status allows it (`lib/import/ui/steps.ts`).
- **One change at a time per import** (`MutationGate`): further taps are ignored, controls disabled, "Updating…" shown. A 409 `CONFLICT` within 65 s after one of our own requests lost its reply (network) is treated as ours and reloads quietly; any other `CONFLICT` shows "This import was changed somewhere else. The latest version is shown." and reloads.
- **Messages:** the server's own text whenever it sends one; `lib/import/ui/messages.ts` only for codes sent with a generic body. A test scans `lib/import` and `app/api/import` for every `conflict("…")` / `badRequest("…")` / guard code and fails when one has no local text.
- **Mapping screen:** never POSTs when a proposal is stored; on `MAPPING_IN_PROGRESS` it polls the read route every 2 s up to 100 s, then asks again (by then the server answers manual / TIMEOUT). The manual reason is shown only right after the proposal (the server does not store it); after a reload the screen says "Choose the column for each field yourself." Layout "Customers only" hides the Pledge and Item groups and sends them as "not in this file". The "answers asked again" count is `COLUMN_VALUE_ANSWERS` present in the stored answers, per subject for map-type answers, and only when the mapping was confirmed before and differs.
- **Answers:** "No compounding" sends `compoundingDuration: "MONTHLY"`, as the new-pledge form does (the API requires one; the interest engine ignores it for simple interest). "Purity for each item type and metal" sends `{ mode: "TABLE", rows: [] }`; the pairs are then asked in the Item setup table, and saving them merges into the stored table (same pair replaced). A typed number is checked against the server's decimal pattern as text; nothing is parsed in the browser.
- **Item setup:** a line's draft is the owner's choice, else its `suggestedType` (marked "Suggested"); nothing else is pre-selected. "Create new type" uses the item text and is offered only up to 50 characters.
- **Row sheet:** found by `rowRef` after every change; if the row is gone (excluded, merged, moved off the page) the sheet closes with "This row changed after the last update and is no longer here." Unsaved typing is kept across other changes (editors are keyed by `rowRef`, not revision). Save sends the changed fields one PATCH each, in order, stopping at the first failure. A linked customer's fields are not editable (the file's details are ignored for it). Items to place show their candidates as "Pledge from file row N" (the API gives row references, not names).
- **Pages** are clamped after a change empties one.
- **Import:** the button opens "Import now?" with the counts and the no-cash-book / undo notes. A commit started in this tab runs its chunk loop at once; an import found COMMITTING any other way (reopened tab, another device) shows **Continue import** instead, so a stale page never writes without the owner. Lost replies and 5xx without a stored failure are retried 3 times (1 s, 2 s, 4 s), then "Continue import". `beforeunload` warns while the loop runs. Every step re-reads the import when the tab becomes visible again.
- **Undo:** one shared sheet; after a successful undo the page refreshes when the sheet closes, so the removed counts can be read first.
- Nav: the enabled answer is cached per Clerk user id for the life of the page; a failed check is not cached and shows no entry.
- The client keeps its own copy of the 4 MB cap (`lib/import/ui/upload.ts`), pinned to `IMPORT_LIMITS.maxBytes` by a test. The picker's `accept` lists both extensions and MIME types, plus `application/vnd.ms-excel` (how Windows labels CSV); an `.xls` picked that way is refused by the name check.

**Phase 5 follow-up (owner decisions 2026-12-01: English-only until after the demo; the list gets Discard)**
- **Discard** (`components/import/DiscardFlow.tsx`, `lib/import/ui/discard.ts`): on the list and in the flow header beside the status (owner's choice of placement), only for UPLOADED / MAPPED / IN_REVIEW, pinned to the server's `OPEN_STATUSES` by a test. The confirmation text is the owner's. After a discard the toast "Import discarded." shows (owner's choice); the list refreshes and clamps its page, the flow screen goes back to `/import`. On the flow screen the discard runs through the page's `MutationGate`. A 409 / 404 refusal shows its message with **Close**, and closing re-reads (the import moved on); a network error or 5xx keeps the confirm button for a retry. The route's refusals carry generic bodies, so the owner reads the local texts for `NOT_OPEN` / `NOT_FOUND`.
- **Bug fixed: toasts never showed on the import pages.** The screens called `showToast` (CONFLICT from another tab, row gone, item placed or excluded, import finished), but nothing mounted `<Toast />` there, so every one was dropped. The import layout now mounts it once; it stays mounted across `/import` ↔ `/import/[id]`.

**Not verified by Claude:** the screens were not clicked through in a browser (signing in through Clerk is not possible in the session). Typecheck, tests, strict lint and the build pass; the click-through is `docs/import-manual-test.md`.

## Item types step (2026-12-02/03)

Owner decisions D1–D6 and A1–A12 are in `docs/import-feature.md` §3. Decisions made while building, not covered there:

**Staging** (`lib/import/stage/itemType.ts`, `itemTypes.ts`, `items.ts`)
- `typeName` is the stored spelling of a type name (`cleanText`, NFC, inner whitespace collapsed, trimmed); `labelKey` = `typeName` in lower case. One chain, so a zero-width space or NBSP inside a name now compares as a space.
- `indexCatalogue`: one type per name. When the shop's list writes a name twice ("Nath Set", "Nath  Set"), the standard type is used, else the oldest (catalogue read `isDefault desc, createdAt asc, id asc`, in staging and in the commit). Before, staging took whichever came first in an unordered read and the commit the last: they could disagree.
- Types are settled once every item is built (`settleItemTypes`), because a line's type can be a new type another line names. The issue order on an item is kept as before (a type problem after the metal problem, before the weights).
- A row's line is always the line of its **file** text. An edit of `item.itemType` is the row's own type (read against the shared list by `labelKey`, never through synonyms); an edit of `item.itemName` changes only the name. Before, an item-type edit was read as text (a new type "Payal" on a row would have been read as Anklet) and, with one description column, also replaced the item name.
- A text lost in export (`?????`) on a row that has its own type: the error moves to the item name (the type is fixed, the name is still lost).
- New types are created only when at least one item uses them (as before). A new type's spelling is the first item built that uses it (as before); lines are listed by their first sheet row.
- The `ITEM_SETUP` question no longer carries `itemRows`; it keeps the counts and `purityRows`. Its message text is unchanged (no screen shows it).

**API** (`lib/import/review/`)
- Names: 1–50 characters after `typeName` (the app's rule); control characters refused (the app has no character rule; a NUL would fail in Postgres there and here). Answer keys up to 1,000 characters (long item texts).
- An existing type (`MAP`) is checked against the shared list after the change, before anything is saved: 400 `UNKNOWN_ITEM_TYPE` with its own text. A new type named in the same request counts.
- A row's item type: a name in the shared list (400 `UNKNOWN_ITEM_TYPE` otherwise), never blank (400 `VALIDATION`), `reset` goes back to the step.
- The lines are stored in `Import.staged` but sent only on `GET …?itemTypes=1`; change replies leave them out. An import staged before the step gets its lines worked out on read (a staging run, nothing saved) until its next change (A2).

**Commit** (`lib/import/commit/store.ts`): new types are inserted with `ON CONFLICT ("userId", label) DO NOTHING` and read back: a label the app writes in the same instant is linked, not a failed chunk. `finish` empties the lines and the list in the kept `staged` JSON (they hold the file's texts).

**Screens**: the Save button sits in the shared bottom action bar (`StickyActions`, as the preview's Import). The leave warning reads the step's unsaved count through a ref the step registers; the browser's own prompt covers reload and close. "Seen" lines (A12) are the page on screen plus every page the owner left.

**Fuzz test** (`tests/import/stage/fuzz.test.ts`, added before this change at the owner's request): 400 fixed-seed random files across every layout, random answers, exclusions, edits (including item-type edits) and placements. Checks: every kept row is in exactly one pledge or one unplaced item, gives exactly one item unless the item is excluded, is in at most one customer; counts match the lists; a second run gives the same result; coverage floors so it cannot pass vacuously. Passed on the code before the change, after the staging change, and at the end.

**Samples unchanged**: every sample's stage output (counts, blockers, questions, notices, every customer, pledge and item with its issues) was saved before the change and compared value by value after the staging commit and at the end: no difference (JSON key order inside an item differs: the type is now set after the weights). The fixture answers built from the new lines equal those the old Item setup rows gave.

**Measured**: staging 2,000 distinct item texts takes 146 ms (pure, no database, laptop; `tests/import/stage/itemTypesStep.test.ts` prints it).

**Measured on import-dev, from a laptop** (`IMPORT_DB_TESTS=1 npx vitest run tests/import/import.db.test.ts -t "2,000"`; two runs, timings vary run to run):

| | 2,000 rows, 2 item texts | 2,000 rows, 2,000 distinct item texts |
|---|---|---|
| `Import.staged` | a few KB of lines | 442 KB with every line open (397 KB of it the lines), 570 KB settled |
| Preview page read, 50 rows | 1.7 s | 6.6 s, 10.2 s |
| Item types read (`?itemTypes=1`, reply 400 KB) | – | 6.2 s, 8.1 s |
| confirm mapping, whole request | 11.9 s | 12.0 s, 5.7 s |
| one Save of all 2,000 lines, whole request | – | 13.4 s, 24.2 s (no transaction timeout) |

Every import route reads `Import.staged` whole, so with many distinct texts every read carries the lines, even when the reply leaves them out. From a laptop that is the ~300 KB/s link (see Phase 4 above); not measured from `sin1`. If it is slow there too: have Postgres leave the lines out of the plain read (`"staged" #- '{stage,itemTypeLines}'`), no column change needed; or store them in their own column (a schema change).

### Known edge cases (accepted)

- **A type created in the app in the same instant as the commit inserts it, in a different case** ("payal" while the import inserts "Payal") is not caught: the unique index on `(userId, label)` is exact. An exact same label is linked (`ON CONFLICT`). Closing it needs a change on main (the item-types route, or a case-insensitive index).
- **Record ids `type:<label>`** keep the type name in `imported_records`, also after undo (listed in `docs/import-open-items.md`, Phase 7).
- **Purity pairs typed for a new type that is then renamed** stay in the stored answer unused; the new name's pair is asked again.
- **A line matched automatically to metal-named types** (a shop with "Gold Chain" and "Silver Chain" only) shows both; an answer on that line applies to all its rows whatever their metal.
- **Browser back / forward inside the app** is not intercepted by the leave warning (the step buttons, the back link, reload and close are).
- **An old in-review import with an item-name edit on a one-column file**: the edit now changes only the name; the row stays on the line of its file text (A10).
- **A shop type that means the same as a standard one** (a custom "Payal" beside "Anklet") makes later files ask more often: a text spelled neither way (पायल) is a tie and left open (A7).
- **Pre-filled new names keep pair words and abbreviations** ("टॉप्स जोड़ी", "भ. कड़ा", "मंगलसूत्र मणी माला में"): the cleaned text drops metal words, numbers and bracket codes only. Left as is for the owner's decision (examples in the phase summary).

## Item types step review fixes (2026-12-23)

13 findings of the step's review, owner decisions O1–O3 (`docs/import-feature.md` §3). No schema change, migration or dependency.

- **Escape in the row sheet's type picker** closes only the picker. Radix Dialog listens for Escape on `document` (capture); the picker adds a `window` capture listener while open (`trapEscape`, `lib/import/ui/typePicker.ts`), which runs first. The shared Sheet is unchanged.
- **The shared type list survives a change**: `summaryOf` (now `lib/import/ui/stageSummary.ts`) keeps `itemTypeList`; before, the Preview's row picker emptied after any change.
- **Undo strips `staged` as finish does** (`lib/import/commit/strippedStaged.ts`): no item text of the file is left in `Import.staged` after undo either. Undo also empties `newItemTypes` (`undoneStaged`; owner decision 2026-12-24, nothing reads it after an undo); finish keeps it. DB test in `commit.db.test.ts`.
- **An item text whose key is longer than `MAX_ANSWER_KEY` (1,000)** gets no line; its rows get "Choose the item type". The schema's key limit is the same constant, so Save never sends a key the server refuses.
- **Imports staged before the step** get fresh blockers, questions and counts with their fresh lines on GET (`withItemTypes` returns the whole fresh summary). GET still writes nothing; commit start still answers 409 BLOCKED.
- **Answer keys named like `Object.prototype` properties** ("constructor", "toString", "__proto__", also as status, compounding or month words): every map read goes through `ownValue` (`lib/import/ownKey.ts`), and maps are built with `Object.fromEntries`/Map. Zod's `z.record` dropped a `__proto__` key silently; `answers()` now reads the entries itself.
- **One catalogue order** (`lib/import/catalogueOrder.ts`) for staging and commit.
- **The ITEM_SETUP row count** includes rows waiting only for a purity. Only the server number changed; no screen shows it.
- **O3**: `catalogueMatcher.metalVariants(text)` gives `{GOLD, SILVER}` only when a key's labels are exactly one gold and one silver label and no plain one. Off when the metal column failed or the earlier answer is gone. A line is AUTO only when the match found a label (`autoLabels`), so an O3 line waiting for its metal is not "Matched automatically".
- **O2**: the line carries `bothMetals` when rows without their own type have known gold and known silver metals.
- **Unsaved count** = what Save would send. An unfinished choice (existing type not picked) is skipped; a blank new name is "Type a name for the new type." and is not sent either. A too-long name or a bad purity still blocks Save.
- **O1**: `lib/import/ui/draftStore.ts`. Key `importDraft:itemTypes:<importId>`, value `{v, revision, types, metals, purity}`. Restored in the step's read effect (never in a state initializer), once per visit (ref guard), against the revision of that read's reply. Writing starts only after the restore ran. A Save stores what it did not send (an unfinished line) under the reply's revision. Discard, import start and undo clear it on success only.
- **Case-only race** (finding 8): docs only, see "Known edge cases" below and `docs/import-open-items.md` "Fix on main".

Decisions made in the build: seen lines (A12) are not stored; drafts on screen survive a revision change while the step is open, and storage follows them; an unfinished line stays in the "Not saved" filter; suggestions are not counted as unsaved.

Found, report only (no code change; both in `docs/import-open-items.md` "Fix on main"): `itemTypeLabelKey()` and `labelKey()` can disagree; `DELETE /api/item-types/[id]` counts uses by exact label.

## 2,000-row timings measured 2026-11-28/29 (over the 15 s test limit; not a verdict)

Measured from the developer laptop while the import-dev database was slow, so these figures say more about the link to the database than about the code. The tests' limit is half the 30 s transaction timeout (15 s).

| Test | Measured | Conditions |
|---|---|---|
| Re-stage after a change (`import.db.test.ts`, "2,000 rows"), with the undo `labelKey` change | 18.6 s (edit) | run on its own, 2026-11-28 |
| Same test, last commit without the change | 109 s (edit) | run on its own, 2026-11-28 |
| Slowest commit chunk (`commit.db.test.ts`, "2,000 pledges") | 18.5 s | full DB-test run while `npm run build` was also running, 2026-11-28 |
| Same test | no figure: the test hit its 600 s timeout (926 s wall-clock) and ended with a Neon "network error or non-101 status code" | run on its own, 2026-11-29 |
| Re-stage after a change (`import.db.test.ts`, "2,000 rows") | 19.4 s (edit request), of which 18.2 s loading the sheet, changes and shop context; staging 110 ms CPU; save transaction 2.1 s | run on its own, 2026-12-01; the other 3 tests of the file pass |
| Slowest commit chunk (`commit.db.test.ts`, "2,000 pledges") | 15.02 s (10 chunks, 9.3–15.0 s; whole commit 139 s); undo of 2,000 pledges 4.4 s | run on its own, 2026-12-01; every count and undo check of the test passed before the timing check; the other 35 tests of the file pass |

The undo change does not touch re-staging or chunks; the run without it was slower still. Re-measure from a Vercel preview, next to the database (see `docs/import-open-items.md`, Phase 7).

## Known edge cases (accepted)

### Phase 6

- **An item type removed by undo while another import is `IN_REVIEW`** is caught when that import's commit start re-stages it with the shop's catalogue as it is then (an undo that ends while the start waits for the lock makes the start a 409 `CONFLICT`, and the next start re-stages). If the owner had mapped item texts to that type, they are asked again in the Item setup table; if the owner had answered "create it", it is staged as a new type of this import and created by its commit, as answered. Nothing is written with a label the catalogue no longer has.
- **The bulk-forfeit side of a rare deadlock still gets a generic error.** Undo locks the users row, then the import's pledges and customers; bulk forfeit (`/api/ltv/forfeit`) locks its pledges and then reaches customers and the users row through its inventory items and cash entries. When the two meet on the same pledges and customers in an unlucky order, Postgres cancels one. If it cancels undo, undo runs again (deadlock retry). If it cancels the forfeit, that existing route has no retry and answers its generic error; its transaction rolled back, so nothing is half-written, and the owner can repeat it. The route is not part of the import feature and was not changed.
- **Undo can delete an import-created item type that a brand-new pledge used a moment before.** Undo decides "no pledge or inventory item uses this label" without a lock on the catalogue; a pledge created in another tab between that read and the delete (pledge create checks the label against the catalogue, then stores it) keeps its label as plain text, while the type itself is gone from the catalogue and the dropdown. No data is lost and nothing breaks (`PledgeItem.itemType` is a string, not a reference); the owner can re-create the type. Owner decision (Phase 6 review): not fixed.

- **The latest-import order comes from the app server's clock.** Undo allows only the shop's latest import; "latest" is decided by each import's first `ImportedRecord.createdAt`, which is the `now` of the app server that wrote it, not the database clock. Imports of one shop write one after the other under the shop's import lock, so the order holds as long as the servers' clocks agree to within the time between two imports.
- **Other writers of the `users` row wait while an undo runs.** Undo locks the shop's `users` row first and holds it to the end of its transaction (about 3 s for 2,000 pledges). The Razorpay subscription webhook and the `/api/access` self-heal write that row too, so for a shop that is undoing they wait for the undo to finish and then go ahead. Nothing fails; they are only that much slower.
- **The commit's label map keeps one of two catalogue labels that differ only in spacing.** The commit maps a staged label to the catalogue label with the same `labelKey`; if the catalogue holds two labels that differ only in spacing ("Nath Set" and "Nath  Set"), the map keeps one of them (the later one in catalogue order) and items are stored with that one. Expected only in legacy data: the import itself never creates such a pair (it compares with `labelKey`), and the item-types API refuses a duplicate that differs only in case. Note that the API only trims the label and the unique index `(userId, label)` is exact, so a label with a doubled inner space can still be created there; not changed (outside the import feature).

### Phase 3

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

- `npm run build` prints `GET /api/market-rates failed: Dynamic server usage ... used headers` while collecting pages. The build still succeeds. The route is not part of the import feature and was not touched; whether the message is older than this branch was not checked.
- `app/api/customers/[customerId]/pledges/route.ts` accepts any `pledgeDate` string (already listed in CLAUDE.md "Known gaps"). The import validates dates itself (`targetSchema.ts`: real calendar date, 1990-01-01 to tomorrow).
- The customer portal (`app/view/[token]/page.tsx`) treats every pledge that is not `RELEASED` as open: a `SOLD` pledge gets live interest and is added to the total due. Not specific to imports (a pledge sold to inventory in the app behaves the same), but an import can create `SOLD` pledges, so their customers' portal would show them as due. Not touched.
- ~~Release page and sell page closed cards show `₹0` for a missing receivable~~ and ~~Reports → Released shows interest 0 and the loan as the receivable~~: fixed in `f311092` for imported closed pledges (see the table above).
- Customer page "Outstanding" counts the loans of `SOLD` pledges as outstanding (`app/(CustomersDetails)/customers/[customerId]/page.tsx:336-339`). Not specific to imports. Not touched.
- `rm -rf .next` was not run after the Phase 6 migration (the command was not permitted in the session). Clear it before the next `next dev`.
- `components/ui/ThemedSelect.tsx`: the trigger is a `div` with `onClick`, so the select cannot be opened from the keyboard and has no button role or expanded state for screen readers. The import screens use it as the brief requires. Not touched (shared component).
- `components/ui/ThemedDatePicker.tsx:154`: the "today" highlight compares with `new Date().toISOString().slice(0, 10)`, which is yesterday between 00:00 and 05:30 IST. Display only: the value it sends is built from local date parts and is correct. Not touched (shared component).
- `app/api/item-types/[id]/route.ts` (DELETE) removes a custom item type without checking whether a pledge item or an inventory item uses it. The import copes (a deleted type re-opens its line, or stops the commit by name), but the app lets a used type disappear from the list. Not touched.
