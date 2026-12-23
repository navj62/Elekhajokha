# Excel/CSV Import — Build Brief (v2, matched to the repo)

Feature for E-Lekha-Jokha: a shop owner uploads their own Excel or CSV ledger, reviews and fixes it in an editable preview, answers questions about anything unclear, and imports customers, pledges and pledge items into their account.

Read this whole file and `CLAUDE.md` before starting any phase. Work on **one phase per session**, on branch `feature/excel-import`, and **show a plan before writing code**.

---

## 1. Rules for the coding model

1. **Ask, don't decide.** Any product decision not settled in section 3 is mine. Stop and ask me with the AskUserQuestion tool: 2–4 options, your recommendation first, trade-offs for each. Never pick silently and never write a guess into code.
2. **Fixed contracts.** `lib/import/targetSchema.ts` and `tests/import/targetSchema.test.ts` are the contract. Do not change them without asking me first and explaining why.
3. **Every phase ends green:** `npx tsc --noEmit`, `npm test`, the CI lint config (`npx eslint . --config eslint.config.ci.mjs`) with no new errors, no new strict-lint errors in new files, and `npm run build`.
4. **Isolation and security rules** are in sections 13 and 14 and in `CLAUDE.md`. They override anything else in this file.
5. **Reuse, don't duplicate.** Use the existing helpers listed in section 11. Do not re-implement interest, weights or the interest-rate rule.
6. **Small commits** with clear messages. End each phase with: what was built, files changed, how it was tested, decisions you made on your own, open questions.

---

## 2. Scope of version 1

- **In:** `.xlsx` and `.csv`, up to **2,000 data rows** and **4 MB** (Vercel rejects request bodies over 4.5 MB).
- **Out (later):** PDFs, scanned registers and photos, background job queues, importing payment/transaction history.

---

## 3. Settled decisions

| Topic | Decision |
|---|---|
| Uncertainty | Whenever something is ambiguous, ask the user. Never guess. |
| Unsure = "Needs your check" | When staging is unsure about people, pledges or items, it never guesses and never pre-selects an answer. It marks the affected rows **"Needs your check"** with the reason, and the import stays blocked until the owner fixes, answers or excludes them. Examples: same name and same pledge number but a different town, address or mobile; an item whose pledge number belongs to two customers. Label suggestions in the Item setup table (Tops → Earrings, लेडीज अंगूठी → Ring) are owner-confirmed spellings, not guesses about people or pledges, and stay. |
| Review | In-app editable preview. |
| Rows still broken at import | User can **exclude** rows; excluded rows are dropped. Included rows must have zero errors and zero open questions. |
| Scope of files | Version 1 can import customers only, from files with no pledge columns. |
| Status | Defaults to `ACTIVE`. `OVERDUE` is never imported. Phase 3 rule per row: use the status column when the row has a value; otherwise `RELEASED` if the release date is present, else `ACTIVE`. |
| Interest | Rate is **percent per year** (`calculateHybridInterest` takes an annual rate). Interest figures in the file are ignored. |
| Financial terms | Never guessed. Missing rate or compounding → ask once for the whole file. |
| Customer matching | By normalized name (`normalizeNameKey`), ignoring deleted customers. Same name + same region in the file = same customer. Same name, different region → ask. Name matches an existing customer → **always ask** (link or create new). No match → create. |
| Decimals | Money, weight, purity, rate stay strings until the database layer (`Prisma.Decimal`). Sums use Decimal, never JS floats. |
| Purity | Percent, e.g. 91.6 (`Decimal(5,2)`). From a purity column if present. Otherwise one file-wide question with two modes: (a) one default purity for gold and one for silver; (b) a table of purity per item type AND metal (Chain·Gold and Chain·Silver are separate rows). The catalogue (`PledgeItemType`: id, label, isDefault, userId) stores no purity or metal defaults, so the table is not pre-filled. Every item gets its value, editable per item later. |
| Metal | From a metal column when the row has a value; else detected from item-name words (gold: सोना, सोने, gold …; silver: चांदी, चाँदी, silver, chandi …); else asked once per item type ("Is <type> gold or silver?"). The answer applies only to items of that type whose metal is still unknown. |
| One weight column | Asked once: "Use it as both gross and net weight?" Yes → copied. No → net weight is an error the owner fills. |
| Duration in days | A column whose header says दिन / days / din holds the loan period in **days**. A number inside the header (`(१५ दिन)`, `15 days`) is not treated as a unit. Days convert to `durationMonths` with the interest engine's plain-days rule: whole 30-day months, then leftover ≤ 2 days adds 0, ≤ 15 adds 0.5, more adds 1; minimum 0.5. If every value in a day column is a small count (1–12), nothing is guessed: one file-wide question with the options Days / Months / Do not import this column, and, when the header contains a number N, a first option "Periods of N days" (days = value × N, then the same plain-days rule). |
| Region | From the region column. No region column → one file-wide question: one region typed by the owner for all customers / take it from each address (suggest the last part, editable) / use the full address. |
| Address | No address column → one file-wide question: use each customer's region as the address / one address typed by the owner for all. |
| Customers-only layout | Customers are staged with no pledges and no items. |
| Item description | If only one of `item.itemType` / `item.itemName` is mapped, that column feeds both: `itemName` = the text as written; `itemType` = its match against the catalogue. Matching cleans the text first (drops the metal word, digits and bracket codes like `(N)` / `(RS)`) and ignores pair words (जोड़ी, jodi, pair; the quantity is not changed). Common jewellery words are read the same in Hindi, English and transliteration (payal/पायल → Anklet; chain/चैन/चेन → Chain; एरिंग/बाली → Earrings; अंगूठी → Ring; ब्रेसलेट → Bracelet; हार → Necklace; चूड़ी → Bangles; लॉकेट → Pendant; tops/टॉप्स, kada/कड़ा, hasli/हंसली, mangalsutra/मंगलसूत्र are merged across scripts but not mapped to a catalogue type). Catalogue labels are cleaned the same way; when two labels mean the same type and one names a metal ("Gold Chain", "Silver Chain"), the item's detected metal chooses. A text with extra words ("लेडीज अंगूठी") is not matched, but the matching type is pre-selected as a suggestion in the Item setup table. Every distinct text that still has no type is one line of the **Item setup** table. |
| Several items in one cell | An item text that looks like several items (comma, `+`, `और`, `&`) stays **one item**. One file-wide notice lists those rows; the owner edits them in the preview. Such a text never gets a line in the Item setup table: if it does not match the catalogue the item carries the error "Choose the item type". |
| Photo values | A photo value that is not an `https://` link (e.g. a file name) is dropped; one file-wide notice says how many. No error, no question. |
| Same name, same region, different address or mobile | One line of the **Possible duplicate people** table: same person / different. Same person → one customer, first address and mobile kept. Different → separate customers. Until answered the rows stay one customer (the same-name-same-region rule). Same name with different regions is a line of the same table; until answered they stay separate customers. |
| Name matches an existing customer | Always asked, never guessed: one line per matched name in the same **Possible duplicate people** table: link to one of the matching customers, or create a new one. Linked customers are not validated or changed. |
| Review tables count as one step | The **Item types** step (every item text → type, metal, and purity when the purity mode is per type and the pair has no value yet) and the **Possible duplicate people** table each count as **one step** for the owner; each open line inside is one **decision** (a line matched automatically is not one). Both counts are reported (`counts.steps`, `counts.decisions`). |
| Blank or lost name | A row whose customer name is blank or lost in export (`?????`) gets its own staged customer carrying an error, plus its pledge. Never merged by guess. |
| Unusable mobile | Mobile is optional, so unusable numbers (masked, incomplete) are **one file-wide question**: "N mobile numbers aren't valid. Import those customers without a mobile?" Yes → the customers are staged without a mobile and the original stays in `raw`. No → each stays an error on its row. A cell with two different valid numbers remains a question on its row. |
| Tola | A weight written in tola is **one file-wide question**: how many grams is one tola in this file (11.664 g / 10 g), or the owner enters those weights in grams (each then an error to fill). Never converted by guess, never asked per row. |
| Cash book | **Imported pledges write no `CashEntry`.** These loans were paid out in the past. |
| Item types | Settled on their own **Item types** step, before any row is fixed (owner decisions D1–D6, A1–A12 below, 2026-12-02). Checked against the shop's `PledgeItemType` catalogue (`isDefault OR userId`). Every distinct item text is one line: an **existing type** (from the shared list) or a **new type** under a name the owner can edit. A name equal to a type of the shop, or to another line's new name, joins that type (compared with `labelKey` only). New types are created in the shop's list at commit. |
| D1 Item types step | One step, settled before row fixes. One line per distinct item text (grouped by the text's `typeKey`, A4), with row count and up to 3 example rows. Each line: "Existing type" (picker) or "New type" with an editable name. The "Suggested" hint is shown, marked Suggested, never applied without the owner. |
| D2 Joining | An edited new-type name that matches a shop type, or another new type of this import, by `labelKey` joins that type, with a note on the line ("Joins existing type: Chain"); never a duplicate; the shop's own spelling is shown. |
| D3 One list | The shop's types plus this import's new types are one list; every item type dropdown (Item types step, row sheet) reads it. |
| D4 Purity | Per (type, metal): Gold Chain and Silver Chain stay separate. |
| D5 Save and undo | New types are saved to the shop's list on import. Undo removes only types the import created and nothing else uses (pledges, inventory). Types that existed before, or that a line joined, are never removed. |
| D6 Names | Names are edited only on the Item types step. A row's own type is chosen from the shared list, with an "Edit item types" link. |
| A1 Row vs line | A type chosen on a row wins over its line; the line shows how many rows keep their own type; the row offers "Use the Item types step's choice". |
| A2 Old imports | Imports in review before the step load as they are (answer format unchanged). A row's own type that is not in the shared list is an error on that row. |
| A3 Every text | Every distinct text has a line, also those matched automatically ("Matched automatically"), which can be changed and are not decisions. |
| A4 Grouping | Lines are grouped by `typeKey` (metal words, numbers, bracket codes, pair words dropped; synonyms merged). `labelKey` stays the one comparison of type names. |
| A5 Order | Columns → Questions → Item types → Preview. The Preview is locked while a type, metal or purity line is open; Questions stay open. |
| A6 Renaming | Renaming a line changes only that line; lines that gave the same name keep it. A new type of this import picked from the list is stored as that line's own name. |
| A7 Twin types | When two shop types fit a text equally and the metal cannot decide, the one spelled like the text wins; otherwise the line stays open. |
| A8 Big lists | 50 lines per page, search, filters; a searchable type picker that works fully by keyboard; choices kept across pages; a warning before leaving the step with unsaved choices. |
| A9 Line text | Line title = the text as first written (+ "and N other spellings"); a new name starts from the cleaned text. |
| A10 Item name | The item name stays as written in the file, whatever type is set on the step or on a row. |
| A11 Purity from a row | A row choice that opens a purity line keeps the owner in the Preview, with a note; the lock applies when entering the Preview. |
| A12 Suggestions | Save stores a suggestion only for lines that were on screen. |
| O1 Unsaved choices kept (2026-12-23) | The Item types step's unsaved choices (type, metal, purity as typed; nothing else from the file) are kept in this tab's sessionStorage per import and revision, and restored when the owner comes back to the step, however he left it ("Unsaved choices restored."). If the import changed meanwhile (another revision, e.g. another tab), they are dropped ("Your unsaved choices were cleared because the import changed."). Cleared after a successful Save (only what it sent), Discard, import start and undo; never after a failure or a 409. The "Leave without saving?" warning stays where it works; its sheet says the choices are kept in this tab, or, when tab storage is not working, that they are lost. An unfinished choice (an existing type not yet picked) is not saved, not counted and does not trigger the warning; its line shows "Not finished". |
| O2 Gold and silver rows (2026-12-23) | A line whose rows include known gold and known silver rows, with a type picked by the owner, shows: "This name has gold and silver rows. Your choice applies to both. You can change single rows in the preview." |
| O3 The metal decides the type (2026-12-23) | When the only types that fit a text are the gold and silver variant of one name (e.g. Gold Chain and Silver Chain, no plain Chain) and a row's metal is unknown, only the metal is asked; the type follows ("The type follows the metal: Gold Chain for gold, Silver Chain for silver."). It counts as one decision. The owner can still pick a type by hand. |
| Dates | **Backdate:** `Pledge.createdAt` = pledge date; a newly created `Customer.createdAt` = their earliest imported pledge date. Existing (linked) customers are not changed. Items follow the pledge route's convention (1 ms apart). |
| Audit | Every imported pledge gets one `PledgeAudit` row with a **new `IMPORTED` action** (additive enum value). |
| Traceability | `Import` and `ImportedRecord` tables, as `CLAUDE.md` requires. **No new columns on existing tables**, no text tags in `remark`. |
| Parser | `exceljs` (already a production dependency). Do not add SheetJS to runtime. |
| Locks and rate limits | Database-based (no Redis in this project). |
| AI model | Free tier, behind an OpenAI-compatible interface configured by env vars (section 6). |
| Upload | The file is parsed inside the upload request and **the file itself is never stored**. Only the parsed sheet is kept (until commit, discard or retention cleanup). The upload cap is **4 MB**, checked on `Content-Length` and on the actual bytes. Several sheets → the sheet list is returned and the browser sends the same file again with the chosen sheet; nothing is stored in between. |
| Retention | Staged data, and anything else that holds file contents (the parsed sheet, edits, answers), is deleted **7 days after the last activity** on an import that was never committed. The cleanup job is Phase 7. |
| Daily limits | Per shop per day (IST calendar day): at most **10 uploads** and **5 AI mapping calls**. A mapping reused from the cache does not count. Over the AI limit → manual mapping, never an error. A discarded import still counts as an upload. |
| Discard | Discarding an uncommitted import deletes its parsed sheet, staged rows, edits and answers and keeps an empty record with status `DISCARDED`, so the daily upload limit cannot be bypassed. |
| Excluding | An exclusion is a set of sheet rows. Excluding a customer excludes their rows and their pledges' rows. Excluding a pledge that is the customer's only row drops the customer too. Excluding one item of a pledge with several items drops only that item. |
| Mapping change | When a confirmed mapping is replaced by a different one, row edits, exclusions, placements and row answers are kept. Every file-wide answer about a column's values is cleared and asked again: rate unit, date order, single weight column, duration unit, weight-unit words, tola, status words, invalid mobiles. |
| Item hint: tops | tops / टॉप्स is pre-selected as **Earrings** on the Item types step (marked Suggested); the owner confirms it. It is a suggestion, never a match. |
| Imported RELEASED / SOLD pledges | An imported `RELEASED` pledge stores status `RELEASED` and its release date only. Interest settled, amount received and the other release figures stay empty, and no `RELEASED` audit row is written. A `SOLD` pledge stores its sale price as given (no inventory item is created). `OVERDUE` is never imported. |
| Commit limit | No separate daily limit on commits (the upload limit already bounds them). Only one import per shop can be committing at a time. |
| Staged data after commit | When the commit finishes, the parsed sheet, staged rows, row changes and file answers are deleted in the same transaction. The import record keeps its counts; undo works from `ImportedRecord`. |
| Undo | Undo deletes everything the import **created**: customers it created (never linked existing customers), pledges with their items, their `IMPORTED` audit rows, and item types it created if no other pledge uses them. Allowed on a `COMMITTED` import and on a `FAILED` one (removing what was created so far). Allowed only if nothing has been done by the owner since the commit to any of those pledges or created customers: no transaction, no cash entry, no audit other than `IMPORTED`, no inventory item, no release, no sale, and no pledge or customer value that differs from what the import wrote. A created customer who now has a pledge not from this import also blocks undo. Otherwise undo is refused with the reason. Automatic updates never block undo (the risk job's `last*` columns, alerts, snapshots); `updatedAt` is not used. Imported pledges the owner already deleted by hand are skipped. The import record stays, with status `UNDONE`, as history. |
| Undo scope | Undo is allowed only for the shop's **most recent import that wrote anything** (latest by commit start; discarded and undone imports do not count), and only while **no other import of the shop is `COMMITTING` or `FAILED`**. Otherwise 409 `NOT_LATEST_IMPORT` ("Only the latest import can be undone. Undo the newer import first.") or `OTHER_IMPORT_IN_PROGRESS` ("Another import of your shop is not finished. Finish or undo that import first."). Both are checked under the shop's import lock (the one commit start and resume take), so no import can start or resume committing while undo runs. A `FAILED` import that wrote nothing can always be undone (only its staged data is deleted). |
| Start after a failure | A commit start is refused while another import of the shop is `FAILED`: 409 `OTHER_IMPORT_FAILED` ("Another import stopped part-way. Resume or undo it first."). Imports therefore write strictly one after the other, and a `FAILED` import is always the newest, so it can always be undone. Reviewing the other file is not affected. |
| Undo baseline | Each `ImportedRecord` of a created customer or pledge stores a `fingerprint`: a SHA-256 of the values the import wrote. Undo recomputes it from the live row; pledges are also compared with their `IMPORTED` audit snapshot. No personal data is duplicated. |
| Deleting an imported pledge | A pledge whose only audit rows are `IMPORTED` can be deleted from the app like a freshly created pledge (its `IMPORTED` audit rows are deleted with it). Any other audit row still blocks deletion as today, and so do the `RELEASED` / `SOLD` status blocks. |

---

## 4. The workflow

```
Upload → Parse → AI mapping → Mapping review → Normalize + validate
       → File-wide questions → Item types → Editable preview → Chunked commit → Summary + undo
```

1. **Upload.** Check type (content, not just extension) and size; create an `Import` (status `UPLOADED`). Several sheets → ask which one.
2. **Parse** with `exceljs`. Rows as arrays. Detect the header row; skip blank, title and total rows; handle UTF-8 BOM. CSV values must stay raw text (verify `exceljs` does not auto-convert dates or numbers in CSV; if it does and can't be turned off, ask me before adding a CSV library). xlsx date cells become `YYYY-MM-DD` without timezone shifts (test in Asia/Kolkata).
3. **AI mapping** (section 6). Produces a mapping, not data.
4. **Mapping review.** User sees each target field with chosen column, confidence and sample values; can change any; answers the AI's questions.
5. **Normalize + validate.** Apply mapping in code, normalize (section 7), group rows into customers/pledges/items, validate with `targetSchema.ts`, check item types against the catalogue, store staged rows with their issues.
6. **File-wide questions** (section 8).
6b. **Item types** (section 3, D1–D6, A1–A12): every item text's type, then metal, then purity per type and metal.
7. **Editable preview** (section 9), opened once the item types are settled.
8. **Chunked commit** (section 10).
9. **Summary + undo.**

---

## 5. Data model (Phase 0)

All new; existing tables are not altered except one additive enum value.

- `Import`: id, userId (→ `User.id`, the internal id, not the Clerk id; `onDelete: Cascade`), fileName, fileSize, sheetName, status (`UPLOADED`, `MAPPED`, `IN_REVIEW`, `COMMITTING`, `COMMITTED`, `FAILED`, `UNDONE`), mapping (Json), fileAnswers (Json), counts, error, timestamps. Index on (userId, status).
- `ImportRow`: id, importId, rowNumber, kind (`CUSTOMER`/`PLEDGE`/`ITEM`), ref keys (`customerRef`, `pledgeRef`), data (Json, normalized), raw (Json), issues (Json array of `ImportIssue`), excluded (bool), timestamps. Index on (importId, kind).
- `ImportedRecord`: id, importId, importRowId, entityType (`CUSTOMER`/`PLEDGE`/`ITEM_TYPE`), entityId, action (`CREATED`/`LINKED`), fingerprint (nullable, Phase 6: hash of the values written, for undo), createdAt. **Unique on (importId, importRowId, entityType)** — this makes commit idempotent and resumable.
- `AuditAction` enum: add `IMPORTED`.
- Uploaded files are never stored. The parsed sheet and staged rows contain personal data: deleted 7 days after the last activity on an import that was never committed (section 3; cleanup job in Phase 7).

```ts
type ImportIssue = {
  rowRef: string;
  field: string;
  kind: "error" | "question";
  message: string;
  options?: string[];
  suggestion?: string;
};
```

---

## 6. AI mapping step

**Provider.** One small module with an OpenAI-compatible chat call, configured by `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`. Switching providers needs only env changes. Adding these env names is fine; ask before adding any npm package for it (plain `fetch` is preferred).

**Input.** Header row plus up to 20 sample rows, **masked first**:
- Aadhaar: never sent.
- Mobile: shape only (`98XXXXXX10`).
- Names: letters replaced with `*` except the first letter of each word.
- Target field list and descriptions, generated from `targetSchema.ts`.

**Output** (validated with Zod; one retry with the validation errors; then fall back to manual mapping):
```ts
{
  layout: "ROW_PER_PLEDGE" | "ROW_PER_ITEM" | "CUSTOMERS_ONLY" | "UNSURE",
  fields: { [targetField]: { column: string | null; transform?: string; confidence: number } },
  questions: { field: string; message: string; options: string[] }[]
}
```
- Fields below a confidence threshold (start at 0.8) become questions in mapping review.
- Spreadsheet cells are **untrusted input**. The model only returns a mapping; it never triggers actions.
- Cache confirmed mappings per shop by header signature.
- On rate-limit or provider errors, fall back to manual mapping. The feature must work with no AI at all.

**Eval (Phase 2).** `samples/` holds sample files (never the real migration files in the repo root); `samples/expected/<file>.json` holds correct mappings **written by me**. `npm run eval:mapping` reports per-field accuracy. Adding that script to `package.json` needs my approval.

---

## 7. Normalizers (code, not AI)

Each returns `{ value }`, `{ value, fixed }`, or an issue.
- **Dates →** `YYYY-MM-DD`. Text dates: decide day/month order per column; any first part > 12 means dd/mm; all ambiguous → ask. Find how the existing pledge route stores `pledgeDate` (time of day, timezone) and convert the same way at commit.
- **Numbers →** strip ₹, spaces, Indian/Western thousands separators; Devanagari digits to ASCII; round Excel float noise.
- **Purity →** 8–24 = karats (22 → 91.6), 500–999 = fineness (916 → 91.6), 50–100 = percent; otherwise ask.
- **Weight →** grams. Tola or other units only when the column or user says so; otherwise ask. Gold item above `PLAUSIBLE_GOLD_ITEM_MAX_GRAMS` → question.
- **Mobile →** strip `+91`, leading `0`, spaces, dashes; split combined name+mobile cells.
- **Rate →** all rates in the file below 6 → ask "per month or per year?". Then apply the existing `checkInterestRate` rule.
- **Item type →** clean the item text (drop the metal word, digits, bracket codes), then case-insensitive match against the catalogue; unknown → one question per distinct cleaned text (section 3). A cell that looks like several items is kept as one item and listed in a notice.
- **Metal →** metal column, else item-name words, else one question per item type (section 3).
- **Duration →** a days column converts to months with the plain-days rule; small counts (1–12) are asked, never guessed (section 3).
- **Single weight column →** copied to gross and net only after the owner says yes (section 3).
- **Status →** the status column when the row has a value; else `RELEASED` if a release date is present, else `ACTIVE`. Never `OVERDUE`.

---

## 8. Questions to the user

**File-wide:** sheet; layout if `UNSURE`; how to group item rows into pledges when there is no pledge number; missing rate; missing compounding; rate unit; ambiguous date order; unknown weight unit; each unknown item type (asked once per type, not per row). No region column → ask once: one region for all customers (typed by the owner), take it from each address (suggest the last part of the address, editable in the preview), or use the full address as the region. No address column → ask once: use the region as the address, or one address typed by the owner. No metal for an item type → one line of the Item setup table. No purity column → one question with two modes (one default per metal, or a table per item type and metal). One weight column → "Use it as both gross and net weight?". A days column whose values are all 1–12 → days, months, periods of N days (when the header has a number) or do not import.

Each file-wide or per-column question is asked **once**, never once per row. Item types, metals and purity per type are decided on the Item types step, and "same person?" / link-or-create in the Possible duplicate people table: one step each. Mobiles that are not valid and tola weights are one question each.

**Row-level (one step each):** ambiguous purity cell; more than one mobile in a cell; heavy gold item; anything the schema rejects that has a plausible fix (suggestion pre-selected).

---

## 9. Editable preview

- Built from existing primitives: `components/ui/DataTable.tsx` (table at `lg:`, cards below), `Sheet` (the only allowed modal/sheet), `StickyActions`, `Toast`, `ThemedSelect`, `ThemedDatePicker`. Follow the design tokens in `app/globals.css`.
- Sections: Customers, Pledges (with items). Every value editable; an edit re-runs normalize + validate for that row on the server and saves.
- Errors on the cell with the message; questions inline with option buttons.
- Filters: all / with problems / excluded; counts at the top.
- Per-row **Exclude**. Excluding a customer excludes their pledges (show this before confirming).
- A row's item type is chosen from the shared list (D3, D6); it wins over its line (A1). The Preview opens once the item types are settled (A5).
- Import enabled only when included rows have no errors and no open questions.
- Must work on phones and stay smooth at 2,000 rows (pagination or virtualization; ask me before adding a virtualization package).

---

## 10. Chunked commit

Vercel functions here get at most 60 seconds, so commit runs as **several requests driven by the browser**:

1. **Start:** re-stage with fresh shop data (customers and item types may have changed) and re-validate everything on the server; refuse with the blockers if any; switch status `IN_REVIEW → COMMITTING` with a compare-and-set (`updateMany` where status is `IN_REVIEW`, check count = 1). Only one `COMMITTING` import per shop: check inside a transaction that locks the `User` row. The lock is **`SELECT … FOR NO KEY UPDATE`**, not `FOR UPDATE`: the import paths (upload, AI limit, commit start, resume, undo) wait for each other either way, but `FOR UPDATE` would also hold back every foreign key to the user. A release, sale, payment or new pledge locks a pledge or customer first and reaches the `User` row after (its cash entry's foreign key); undo locks the `User` row first, so with `FOR UPDATE` they would deadlock and the owner's release could be the one cancelled. Import code only. Start is also refused while another import is `FAILED` (section 3), and answers 409 `CONFLICT` when an undo ended between its re-stage and its lock (the next start stages again).
2. **Each chunk** (start with ~50 pledges, tune by measurement) in one transaction:
   - create approved new item types (once; find-or-create by `labelKey` for the shop, a label written by the app in the same instant is linked, not duplicated), create or link customers, create pledges with items, one `PledgeAudit` `IMPORTED` row per pledge, and `ImportedRecord` rows;
   - skip rows that already have `ImportedRecord` (resume and double-click safe);
   - computed fields exactly as the existing pledge route sets them (`metalContent`, Decimal sums for `netWeightOfGold/Silver`, `calculationVersion` from `CALCULATION_VERSION`); leave unset what the route leaves unset;
   - backdate `createdAt` (section 3); **no `CashEntry`, no `Transaction`**.
3. **Finish:** status `COMMITTED`, counts and `committedAt` saved, staged data deleted (section 3). While `COMMITTING`, every staging change is refused. On error: `FAILED` with a safe message; **Resume** continues from the next unrecorded row.
4. **Undo** (section 3): one transaction. Refused with the reasons when an owner action happened since the commit; otherwise deletes the `IMPORTED` audit rows, the created pledges (items cascade), the created customers and the created item types no other pledge uses. Allowed on `COMMITTED` and `FAILED`, only for the shop's latest import and only while no other import is `COMMITTING` or `FAILED` (section 3). It locks the `User` row first (step 1), then the import, its pledges and its customers. Status becomes `UNDONE`.
5. **Summary:** customers created/linked, pledges and items created, item types created, rows excluded.

---

## 11. Existing code to reuse (do not modify without approval)

- Auth pattern: `auth()` → `prisma.user.findUnique({ where: { clerkUserId } })` → `user.id` (see `app/api/add-customer/route.ts`). Build an **import-only** helper in `lib/import/` with this pattern; don't refactor existing routes.
- Subscription state: logic in `app/api/access/route.ts`. Build an import-only server check that gives the same answer; if that needs extracting shared code out of `access/route.ts`, ask me first.
- Pledge creation reference: `app/api/customers/[customerId]/pledges/route.ts` (validation, item-type check, `metalContent`, item `createdAt` 1 ms apart).
- `lib/interest.ts`, `lib/calculateLTV.ts`, `lib/weights.ts` (`metalContent`), `lib/interestRate.ts` (`checkInterestRate`), `lib/pledgeConstants.ts` (`CALCULATION_VERSION`, statuses).
- DB lock patterns: `CronCheckpoint` compare-and-set in `app/api/cron/evaluate-risk/route.ts`; `SELECT … FOR UPDATE` in the pledge and cash-book paths.
- DB-test pattern: guarded by an env flag like `CASHBOOK_DB_TESTS`; add `IMPORT_DB_TESTS` the same way, and use the existing `assertDbTarget` / `ALLOW_PROD_DB` guard so tests can never run against production.

---

## 12. Phases

| Phase | Build | Done when |
|---|---|---|
| P0 | Prisma models + `IMPORTED` enum value + migration on the Neon branch; `ImportIssue` type; feature flag helper; import-only auth and subscription helpers | Migration applies cleanly on `import-dev`; existing tests still pass; helpers unit-tested |
| P1 | Parser (`exceljs`) + normalizers | Unit tests pass on all files in `samples/`; header row correct for each |
| P2 | AI mapping module + masking + eval script | Eval runs; accuracy reported per file |
| P3 | Grouping + validation + issues engine (incl. item types) | Each sample gives the expected customers/pledges/items and issues |
| P4 | API routes: upload, mapping review, answers, row edits, exclude | Route tests incl. auth, subscription, flag off → 404, cross-tenant denial |
| P5 | Mapping review, questions and preview UI | Full flow works on desktop and phone |
| P6 | Chunked commit, resume, undo | DB tests: double-click start, failure + resume, undo blocked by a later transaction |
| P7 | Hardening | Limits, rate limits, retention cleanup, cross-tenant integration test |

---

## 13. Isolation: the feature must not affect the live app

- All work on `feature/excel-import`, merged to `main` only through a pull request I review.
- Development database is the Neon branch `import-dev`. No production credentials in the project folder.
- Migrations are additive only (new tables, one new enum value). Existing columns are never changed.
- Feature flag `IMPORT_FEATURE_ENABLED`, checked on the server, off by default. With the flag off: no nav entry, import routes return 404, the app behaves exactly as today.
- No edits to existing files outside the feature folders without my approval; problems found elsewhere are logged in `docs/import-notes.md`, not fixed.
- Rollout after merge: run the migration on production, enable the flag for my own test shop first, then for real shops.

## 14. Security checklist (must hold before merge)

**Uploads**
- Only `.xlsx` and `.csv`; check content (xlsx starts with `PK`), not just the extension.
- Limits: 4 MB, 2,000 data rows, caps on columns, sheets and total cells. Prefer the `exceljs` streaming reader so oversized or compressed "bomb" files are stopped early.
- Formula cells are read as cached values; never evaluated.
- Never spread parsed objects into Prisma calls; only fields that passed `targetSchema.ts` (strict) reach the database.

**Access**
- Clerk auth, server-side subscription check, feature flag and tenant scoping on every import route (`proxy.ts` only checks sign-in).
- Never trust an id alone: every lookup is scoped, e.g. `where: { id, userId }`.
- Rate limits per shop per day, counted from `Import` rows: 10 uploads, 5 AI mapping calls (section 3). No separate commit limit (section 3).

**AI**
- Only masked samples are sent; Aadhaar never. Output validated and confirmed by the user; it can never trigger actions. Works without AI.

**Data and logs**
- No personal data in logs, error messages or analytics.
- Never read or use the real migration files or `seed-*-log.json` in the repo root as fixtures.
- The uploaded file is never stored. The parsed sheet, staged rows, edits and answers are deleted 7 days after the last activity on an uncommitted import.

**Before merge**
- Typecheck, tests (including `IMPORT_DB_TESTS` on `import-dev`), CI lint and build pass.
- Cross-tenant tests pass.
- `npm audit` shows no new high or critical issues.
- I have reviewed every changed file outside the feature folders.

## 15. Open questions to ask me when you reach them

- Settled (section 3): retention is 7 days after the last activity; limits are 10 uploads and 5 AI mapping calls per shop per day. Settled in Phase 6: no separate commit limit.
- Which subscription plans get the feature.
- Settled (section 3): undo deletes the `IMPORTED` audit rows of the pledges it removes; a pledge with only `IMPORTED` audits can be deleted from the app.
- Settled: rows with a release date import as RELEASED. Settled (section 3): an imported released pledge stores its status and release date only.
- Anything else not settled in section 3.