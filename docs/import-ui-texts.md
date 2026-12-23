# Import feature: every text the owner reads

All wording on the import screens, in one place for review. **Source** says where each text lives, so a change is made once:

- **UI**: in the screen component or `lib/import/ui/*` named in the section heading.
- **Server**: sent by an import route; the screen shows it as sent (owner rule, Phase 5: when the server sends its own message, that text is shown).
- **Stage**: written by the staging engine (questions, options, row problems); shown as sent.

Plurals are written `customer(s)`; the code picks the right form. `N`, `<name>` and similar are filled in.

All text is English. Owner decision: the import screens stay English-only for now; Hindi wording comes after the demo (`docs/import-open-items.md`, "After the demo").

---

## Navigation and page header

| Text | Where | Source |
|---|---|---|
| Import | Sidebar and More sheet entry (shown only when the feature is on for the shop) | UI `components/layout/navConfig.ts` |
| Import from Excel | Import page title | UI `components/import/ImportHome.tsx` |
| Bring your customers and pledges in from an .xlsx or .csv file. You check everything before anything is saved. | Import page subtitle | UI `ImportHome.tsx` |
| Back to dashboard / Back to imports | Back button (screen readers) | UI `ImportHome.tsx`, `ImportFlow.tsx` |
| Sheet: `<name>` | Import header subtitle (not for CSV) | UI `ImportFlow.tsx` |

## 1. Upload (`components/import/UploadCard.tsx`)

| Text | Where | Source |
|---|---|---|
| New import | Card title | UI |
| An .xlsx or .csv file, up to 4 MB and 2,000 rows. The file itself is not kept: only what is read from it, until you import or discard it. | Card text | UI |
| Choose a file / .xlsx or .csv | File picker, nothing chosen | UI |
| `<size>` KB · tap to choose another | File picker, file chosen | UI |
| Upload and read / Reading the file… | Button, idle / busy | UI |
| Which sheet? | Sheet picker title | UI |
| This file has more than one sheet. Choose the one with your customers or pledges. | Sheet picker text | UI |
| Reading the sheet… | Sheet picker, busy | UI |
| Only .xlsx and .csv files can be imported. | Wrong file chosen (browser check) | UI `lib/import/ui/messages.ts` |
| The file is larger than 4 MB. | File too large (browser check) | UI `messages.ts` |
| The file is empty. · Only .xlsx and .csv files can be imported. · The file contents do not match its extension. · This CSV is not UTF-8. Save it again as 'CSV UTF-8' and upload it. · The file could not be read. It may be damaged. · The workbook has too many sheets. · The sheet has too many columns. · The sheet has more than 2,000 data rows. · The sheet has too much data. · The file expands to an unreasonable size. · That sheet does not exist in this file. · No header row could be found in this sheet. | Upload refused by the parser | Server `lib/import/parse.ts` |
| The file is larger than 4 MB. | Upload refused by size | Server `app/api/import/route.ts` |
| No data rows were found under the header row. | Upload refused | Server `lib/import/review/service.ts` |
| Today's upload limit is reached. Try again tomorrow. | 11th upload of the day | Server `lib/import/review/store.ts` |

## 2. Imports list (`components/import/ImportList.tsx`, `lib/import/ui/statusLabels.ts`)

| Text | Where | Source |
|---|---|---|
| Your imports | Card title | UI |
| File · Uploaded · Contents · Status · Next step | Table headers (cards use the same as labels) | UI |
| `N` customers · `N` pledges | Contents | UI |
| Columns not chosen yet | Contents before mapping | UI |
| Choose columns · In review · Importing · Stopped · Imported · Undone | Status badge | UI `statusLabels.ts` |
| Continue · Continue import · Resume or undo · View summary | Next-step button | UI `statusLabels.ts` |
| Undo | Button, only where the server allows undo | UI |
| Discard | Button, only for Choose columns and In review (see "Discard" below) | UI `lib/import/ui/discard.ts` |
| No imports yet. Upload a file above to start. | Empty list | UI |
| Page `N` of `M` · Previous page · Next page | Paging | UI |
| Try again | After a failed load | UI |

## 3. Columns (mapping review) (`components/import/MappingReview.tsx`, `lib/import/ui/fieldLabels.ts`)

| Text | Where | Source |
|---|---|---|
| Columns | Card title | UI |
| Reading your columns… | While the first proposal is made | UI |
| Your columns are still being read in another window. This can take up to a minute. | While another request waits for the AI | UI |
| Choose the columns myself | Way out after a failed proposal | UI |
| Suggested automatically. Check each column before you continue. | Source line: AI | UI |
| The same columns as your last import of a file with these headings. | Source line: cache | UI |
| Choose the column for each field yourself. | Source line: manual, reason unknown (after a reload) | UI |
| Today's automatic suggestions are used up. Choose the column for each field yourself. | Manual: daily AI limit | UI |
| Automatic suggestions are off. Choose the column for each field yourself. | Manual: AI not configured | UI |
| Automatic suggestions are not available right now. Choose the column for each field yourself. | Manual: AI failed (rate limit, timeout, network, provider, bad output) | UI |
| The values under each choice come from the first rows of your file. | After the source line | UI |
| How is the file laid out? | Layout select label | UI |
| One row per pledge · One row per item (several rows can be one pledge) · Customers only (no pledges) · Not sure: ask me later | Layout options | UI `fieldLabels.ts` |
| Customer · Pledge · Item | Field groups | UI `fieldLabels.ts` |
| Customer name · Town / region · Address · Mobile · Gender · Aadhaar number · Customer note · ID proof photo (link) · Customer photo (link) | Customer fields | UI `fieldLabels.ts` |
| Pledge number · Pledge date · Loan amount (₹) · Interest rate (% per year) · Compounding · Status · Compound interest? · Pledge photo (link) · Pledge note · Loan period (months) · Release date · Sale price (₹) | Pledge fields | UI `fieldLabels.ts` |
| Item type · Metal · Gross weight (g) · Net weight (g) · Purity (%) · Item name · Quantity | Item fields | UI `fieldLabels.ts` |
| Needed | Next to a required field | UI |
| Suggested · Saved · You · `N`% sure | Chip: where the column choice came from; AI confidence | UI |
| Not in this file | Column option | UI |
| For example: `a · b · c` | Sample values of the chosen column | UI |
| Not sure about this column. Check it. | AI confidence below 0.8, no AI question text | UI |
| (the AI's own question for the field) | AI confidence below 0.8 | Server (AI output) |
| Use these columns / Reading the rows… | Confirm button, idle / busy | UI |
| Choose the column with the customer's name. | Confirm with no name column | UI `messages.ts` |
| A chosen column is not in this file. Choose again. | Server refused a column | UI `messages.ts` |
| Change the columns? | Warning sheet title | UI |
| `N` answer(s) you gave about this file's values will be asked again. Your row changes and exclusions are kept. | Warning sheet text | UI |
| Keep the old columns / Change columns | Warning sheet buttons | UI |

## 4. Questions (`components/import/QuestionsStep.tsx`, `PeopleTable.tsx`)

### Screen texts (UI)

| Text | Where |
|---|---|
| Columns · Questions (`N`) · Item types (`N`) · Preview · Import · Summary | Step buttons (`lib/import/ui/steps.ts`); Item types only when the file has items |
| Preview opens once the item types are settled. | Under the step buttons while the Preview is locked (`steps.ts`) |
| `N` step(s) left · `M` decision(s) / No questions left. | Header |
| `N` question(s) sit(s) on single rows: answer it/them in the preview. | Header, when row questions exist |
| Item types: `N` decision(s) left on the Item types step. | Header, while the Item types step has open lines |
| Next: item types / Go to preview | Button (Next: item types when the file has items) |
| Question `i` of `n` · Previous question · Next question | Question card |
| Affects `N` row(s) | Under a question |
| Region for all customers · Address for all customers · Interest rate (% per year) | Typed answer labels |
| Percent per year, for example 24 | Rate hint |
| Gold purity / Silver purity · Percent, e.g. 91.6 / Percent, e.g. 80 | Default purity inputs |
| Save answer | Button |
| Type a value first. · At most `N` characters. · Type a number, for example 24 or 18.5. · Type a purity for gold and for silver, for example 91.6 and 80. · Choose an answer first. | Typed-answer problems (`lib/import/ui/answerOptions.ts`) |
| Possible duplicate people | Table title |
| Decide for each name whether the rows are one person. Until you decide, rows with the same name and town stay one customer, and names in different towns stay separate. | Table text |
| Written with different towns · Written with different addresses · Written with different mobile numbers · Already one of your customers · `N` row(s) | Table line |
| Same person · Different people · Link to your customer `<name>` (`<town>`) · Create a new customer | Line choices |
| Set the `N` undecided line(s) to: · Same person · Different people | Bulk action |
| Lines that match an existing customer are not changed. Nothing is saved until you press Save. | Bulk action note |
| Treat these as one person each? · `N` name(s): all rows of each name become one customer. · Cancel · Set to Same person · Nothing is saved yet. You can still change any line before you press Save. | "Same person" confirmation |
| Save decisions / Save decisions (`N`) | Button |

### Questions and options (Stage)

| Question | Options | Source |
|---|---|---|
| How is the file laid out? | One row per pledge · One row per item (several rows can be one pledge) · Customers only (no pledges) | `lib/import/stage/stage.ts`, `stage/options.ts` |
| The file has no region (village or town) column. Where should each customer's region come from? | One region for all customers · Take it from each address · Use the full address as the region (only the first when there is no address column) | `stage/customers.ts` |
| The file has no address column. What should be used as each customer's address? | Use the customer's region as the address · One address for all customers | `stage/customers.ts` |
| `N` mobile number(s) isn't/aren't valid. Import that customer/those customers without a mobile? | Yes, import them without a mobile · No, I will fix the numbers | `stage/stage.ts` |
| The dates in "`<column>`" can be read as day/month or month/day. Which is it? | Day first (31/12/2025) · Month first (12/31/2025) | `stage/pledges.ts` |
| The file has no interest rate. What is the rate, in percent per year, for these pledges? | (typed) | `stage/pledges.ts` |
| The interest rates in the file are small. Are they per month or per year? | Per month · Per year | `stage/pledges.ts` |
| The file does not say how interest compounds. Does interest compound, and how often? | No compounding (simple interest) · Monthly · Half-yearly · Yearly | `stage/pledges.ts` |
| What does the status "`<word>`" mean? | Active · Released · Sold | `stage/pledges.ts` |
| The values in "`<column>`" are all between 1 and 12. What do they count? | Periods of `N` days (only when the heading has a number) · Days · Months · Do not import this column | `stage/pledges.ts` |
| The file has no pledge number. Should rows with the same customer, date and amount be one pledge with several items? | Yes, group them · No, each row is its own pledge | `stage/pledges.ts` |
| `N` weight(s) is/are written in tola. How many grams is one tola in this file? | 11.664 g (standard tola) · 10 g · I will enter these weights in grams | `stage/stage.ts` |
| Which unit is "`<word>`"? | Grams · Kilograms · Milligrams | `stage/items.ts` |
| The file has one weight column. Use it as both gross and net weight? | Yes, use it as both · No, I will enter the net weight | `stage/items.ts` |
| The file has no purity column. How should purity be set? | One purity for gold and one for silver · Purity for each item type and metal | `stage/items.ts` |
| Set up the items in this file: choose the item type and the metal where the file does not say. | (the Item types step's question; not shown on any screen) | `stage/stage.ts` |
| These names appear more than once with different details, or match a customer you already have. Decide each one: same person or different, link or new. | (Possible duplicate people table) | `stage/stage.ts` |

### Notices (Stage, `stage/stage.ts`)

- `N` photo value(s) is/are not https links (for example file names) and was/were not imported.
- `N` row(s) look(s) like several items in one cell. Each is kept as one item; edit it/them in the preview.

## 4b. Item types (`components/import/ItemTypesStep.tsx`, `TypePicker.tsx`, `lib/import/ui/itemTypeDrafts.ts`, `typePicker.ts`)

Owner decisions D1–D6, A1–A12 (`docs/import-feature.md` §3). All UI.

| Text | Where |
|---|---|
| Item types | Card title |
| Each line is one item name from your file. Choose the type it is: one you already have, or a new type. Then choose the metal where the file does not say, and the purity for each type and metal. | Card text |
| All item types are settled. · Go to preview | When nothing is open |
| Search item names | Search box label |
| Needs a choice (`N`) · All (`N`) · New types (`N`) · Matched automatically (`N`) · Not saved (`N`) | Filters |
| No lines match. | Empty list |
| `<text as first written>` · and `N` other spelling(s) | Line title |
| `N` row(s) · row(s) 4, 9, 15 and more | Line rows |
| Needs a choice · Suggested · Matched automatically · Not saved | Line chips |
| `<Gold Chain, Silver Chain>` | Under a line matched automatically to one type per metal |
| Existing type · New type | Line choice |
| Choose a type | Picker, nothing chosen |
| Name of the new type · At most 50 characters. The item name stays as written in the file. | New type name, label and hint (pre-filled with the cleaned text) |
| Joins existing type: `<Chain>` | Note: the name is a type the shop has |
| Same new type as `N` other line(s) | Note: another line gives the same name |
| `N` other line(s) use(s) “`<name>`”. It/They keep(s) that name. | Note: while renaming a name other lines share |
| Your list has more than one type named “`<Nath Set>`”. This one is used. | Note: the shop's list writes the type twice |
| More than one of your types fits this name: `<Anklet, Payal>`. Choose one. | Note: twin types (A7) |
| `N` row(s) has/have its/their own type set in the preview. It/They keep(s) it. | Note: rows with their own type (A1) |
| Every row of this name has its own type set in the preview, so this line needs no choice. | Note: every row has its own type |
| Metal · Gold · Silver | Metal choice |
| Purity · Purity for each item type and metal (percent, e.g. 91.6) · `<type>` · Gold/Silver | Purity card |
| Answer “How should purity be set?” on the Questions step first. · Open the questions | Purity card, while the purity question is open |
| Type a name for the new type. · Item type names can be at most 50 characters. | Line problems |
| Fix the lines marked below before saving. · Type each purity as a number, for example 91.6. | Save problems |
| Save item types · Save item types (`N` change(s)) | Bottom bar button |
| Page `i` of `n` · Previous page · Next page | Paging |
| Type to search · Standard types · Your types · New in this import · No type matches. · Showing 100 of `N`. Type to narrow the list. | Type picker |
| Leave without saving? · Stay on this step · Leave without saving | Sheet title and buttons when leaving the step with unsaved choices (`lib/import/ui/leaveSheet.ts`) |
| Your choices are not saved to the import yet. They are kept in this tab until you come back, unless the import changes. | Sheet text, choices kept in this tab (O1) |
| You have `N` unsaved change(s) on the Item types step. They are lost if you leave now. | Sheet text, tab storage not working |
| That item type is not in the list any more. Choose again. | Server (`UNKNOWN_ITEM_TYPE`), also a local text |
| Unsaved choices restored. | Coming back to the step with choices kept in this tab (O1) |
| Your unsaved choices were cleared because the import changed. | Coming back after the import changed, e.g. in another tab (O1, "Needs your check" tone) |
| This name has gold and silver rows. Your choice applies to both. You can change single rows in the preview. | Note: a type picked on a line with gold and silver rows (O2) |
| The type follows the metal: `<Gold Chain>` for gold, `<Silver Chain>` for silver. | Note: only the metal is asked (O3) |
| Not finished · Choose a type to finish this line. Until then it is not saved. | Chip and note: "Existing type" pressed, no type picked yet |

## 5. Preview (`components/import/PreviewStep.tsx`, `RowSheet.tsx`)

### Screen texts (UI)

| Text | Where |
|---|---|
| Problems · Needs your check · Open questions · Items to place | Count tiles |
| Fix, answer or exclude these before you import. Rows you exclude are left out of the import. | When blocked |
| Open the questions | Link, when file-wide questions are open |
| Open the item types | Link, when the Item types step has open lines |
| Nothing is left to fix. Check the rows, then import. | When not blocked |
| `N` customers (`N` linked to customers you have) · `N` pledges · `N` items · `N` rows excluded | Totals line |
| Customers (`N`) · Pledges (`N`) · Items to place (`N`) · Excluded (`N`) | Tabs |
| All · With problems | Filter |
| Customer · Town · Mobile · File rows · State | Customers table |
| Pledge · Date · Loan (₹) · Items · File rows · State | Pledges table |
| Pledge `<number>` · Pledge from row `N` · Item on row `N` · No name | Row titles |
| Item · Pledge number · Can go into (`N` pledges) · File row · State | Items-to-place table |
| Needs your check · `N` problem(s) · `N` question(s) · Linked · Ready | Row badges |
| No rows with problems here. · Nothing here. · No rows are excluded. | Empty states |
| File row `N` · only its item · Include again | Excluded tab |
| Fix the problems above first · Ready to import · Import | Bottom bar |
| Import now? | Confirmation title |
| This adds `N` new customers, `N` pledges and `N` items to your shop. `N` customer(s) in the file is/are linked to customers you already have. | Confirmation text |
| Imported pledges write nothing to the cash book. You can undo this import afterwards, as long as you have not worked on what it created. | Confirmation note |
| Not yet · Import / Starting… | Confirmation buttons |
| File row(s) `1, 2` | Row sheet subtitle |
| Pledge · Item `i` of `n` · file row `N` | Row sheet sections |
| In the file: `<value>` | Under an edited or normalized value |
| Needs your check: `<message>` | Check issue |
| Not set · Male / Female / Other · Active / Released / Sold · Monthly / Half-yearly / Yearly · Yes / No · Gold / Silver | Select values |
| Choose a type (type picker, as on the Item types step) · Set on this row · Use the Item types step's choice · Edit item types | Item type field |
| Set the purity for `<Chain · Gold>` on the Item types step. · Go to item types | After a row's type is chosen whose type and metal have no purity yet |
| Save changes / Save `N` change(s) | Row sheet button |
| Exclude this customer — Their pledges in this file are excluded too. You can include them again under Excluded. | Exclude, customer |
| Exclude this pledge — Its items are excluded too. If it is the customer's only pledge, the customer is left out as well. | Exclude, pledge |
| Exclude this item — Only this item is left out; the rest of the pledge stays. | Exclude, one item of several |
| Exclude this row — This item is left out of the import. | Exclude, item to place |
| Cancel | Exclude confirmation |
| Excluded. You can include it again under Excluded. · The item was excluded. | Toasts |
| Which pledge does this item belong to? | Place, title |
| Pledge number `<n>` is used by more than one customer in the file. Look at these rows in your file to decide. | Place, text |
| Choose a pledge · Pledge from file row `N` · Put it in this pledge | Place, controls |
| The item was put into the pledge. | Toast |
| This row changed after the last update and is no longer here. | Open row gone after a change (`messages.ts`) |
| This row has no problems left, so it left the “With problems” list. | Same, on the "With problems" filter |
| Updating… | While a change re-stages |

### Row problems and row questions (Stage, shown as sent)

Row questions: "This gold item weighs more than 5000 g. Is the weight in grams?" (Yes, it is in grams · No, I will correct it), "More than one mobile number in this cell. Which one should be used?" / "More than one mobile number next to this name. Which one should be used?" (the numbers), and the purity cell question (Karat (e.g. 22) · Fineness (e.g. 916) · Percent (e.g. 91.6)). Sources: `stage/items.ts`, `normalize/mobile.ts`, `normalize/purity.ts`, `stage/options.ts`.

"Needs your check": "Same name and same pledge number `<n>` but a different `<town/address/mobile>`. Check whether this is the same person." (`stage/pledges.ts`).

Row problem of the Item types step (`stage/itemTypes.ts`): This item type is not in the list any more. Choose another.

Row problems (`normalize/*`, `stage/*`, `targetSchema.ts`): This field is required · Expected text · Expected a number · Expected a number, found Yes/No · Expected a name, found a number · Not a valid number · Number is too large or not valid · Negative amounts are not allowed · Unclear use of a comma in this number. Use a dot for decimals · Not a valid date · Not a real calendar date · Month name not recognised · Use the format YYYY-MM-DD · Date is in the future · Release date is before the pledge date · Not a valid interest rate · Interest rate must be greater than 0 · Enter a positive number such as 12500.50 · Must be greater than zero · Enter a whole number · Enter a whole number of days · Not a valid weight · No weight found in this cell · More than one number in this weight cell. Enter a single weight · A weight cannot be negative · This weight is in tola. Enter the weight in grams · Net weight cannot exceed gross weight · Not a valid purity · Purity must be greater than zero · Karat cannot be above 24 · Fineness cannot be above 1000 · Percent cannot be above 100 · Unknown metal. Use Gold or Silver · Choose the item type · Not a valid mobile number · The number is masked or incomplete, so it cannot be used · Enter a 10-digit Indian mobile number · No name found next to the mobile number · Aadhaar must be 12 digits · Use Yes or No · Enter a valid https:// link · This value was lost when the file was exported (only ? marks are left). Type the real value · The rows of this pledge have different values. Check which rows belong together · Pledge number `<n>` belongs to two customers. Choose which pledge this item belongs to. · The column "`<column>`" is a running number (1, 2, 3 ...), so it is not used as the pledge number. · A pledge needs at least one item · An ACTIVE pledge cannot have a release date · An ACTIVE pledge cannot have a sale price · Required when status is RELEASED · A RELEASED pledge cannot have a sale price · Required when status is SOLD · Not a valid value / Invalid input (schema fallback).

Linked customer notice: "Linked to an existing customer; this file's customer details are ignored." (`stage/customers.ts`).

## 6. Import (`components/import/CommitPanel.tsx`)

| Text | Where | Source |
|---|---|---|
| Import · Importing… | Card title | UI |
| Starting… | Before the first chunk replies | UI |
| Imported so far · `N`% | Progress bar | UI |
| `N` of `M` pledges · `N` of `M` customers | Under the bar | UI |
| Keep this page open until the import finishes. Each part is saved as it goes, so nothing is lost if it stops. | While running | UI |
| This import is not finished. Continue it to write the rest. | Reopened while COMMITTING | UI |
| Continue import | Button | UI |
| Import finished. | Toast | UI |
| (browser's own "leave site?" prompt) | Leaving while running | Browser |
| The import stopped | Card title, FAILED | UI |
| What was imported so far is kept. Resume to continue from where it stopped, or undo to remove what this import created. | FAILED text | UI |
| Resume · Undo | FAILED buttons | UI |
| A customer this import links to (file row `N`) was deleted. Undo this import, then import the file again. · A customer this import links to was deleted. Undo this import, then import the file again. · The item type "`<label>`" was deleted. Re-create this item type, or undo the import. (one message naming all, when several) · A row could not be imported. Undo the import, or try again. · The import took too long and stopped. Nothing was lost. Resume to continue. · Other changes were being saved at the same time, so the import stopped. Nothing was lost. Resume to continue. · The import stopped. Nothing was lost. Resume to continue. | Stored failure message | Server `lib/import/commit/store.ts` |
| The import still has problems to fix. | Start refused (BLOCKED); the preview then shows the new problems | Server |
| Another import stopped part-way. Resume or undo it first. | Start refused | Server |
| Another import of your shop is being imported right now. Wait for it to finish. | Start/resume refused (COMMIT_IN_PROGRESS) | UI `messages.ts` |
| Nothing is left to import: every row is excluded. | Start refused | UI `messages.ts` |
| This import did not stop, so there is nothing to resume. | Resume refused | UI `messages.ts` |
| This import is not being imported right now. | Chunk refused | UI `messages.ts` |
| The import is taking too long. Try again. | Any change timed out (STAGE_TIMEOUT) | Server `lib/import/review/http.ts` |

## 7. Summary and undo (`components/import/SummaryStep.tsx`, `UndoFlow.tsx`)

| Text | Where | Source |
|---|---|---|
| Import finished · Finished `<date, time>` | Summary | UI |
| Customers created · Linked to your customers · Pledges · Items · Item types created · Rows left out | Count tiles | UI |
| Imported pledges wrote nothing to the cash book: those loans were paid out before. | Summary note | UI |
| See customers · Undo this import | Buttons | UI |
| Undo is offered only for your latest import, while no other import is unfinished. | When undo is not offered | UI |
| This import was undone · Everything it created was removed. The record stays here as history. · Back to imports | UNDONE | UI |
| Undo this import? | Confirmation title | UI |
| Undo removes everything this import created: · the customers it created (`N`) · the pledges it created, with their items (`N` pledges, `N` items) · the item types it created, if nothing else uses them | Confirmation | UI |
| Customers you already had, and that this import only linked to, are not changed. If you have worked on any of these pledges or customers since, the undo is refused and you will see why. | Confirmation | UI |
| Keep the import · Undo import / Undoing… | Confirmation buttons | UI |
| Import undone · Everything this import created was removed. · `N` customers removed · `N` pledges removed, with their items · `N` item types removed · `N` item types kept, because other pledges or items use them · Close | After undo | UI |
| This import can no longer be undone. | Undo refused (UNDO_BLOCKED) | Server |
| `N` payment(s) has/have been recorded on imported pledges. · `N` cash book entry/entries belong(s) to imported pledges or customers. · `N` imported pledge(s) has/have been released or sold since the import. · `N` imported pledge(s) is/are now in inventory. · `N` imported pledge(s) has/have been changed since the import. · `N` imported customer(s) has/have been changed since the import. · `N` pledge(s) has/have been added to imported customers since the import. | Refusal reasons, listed | Server `lib/import/commit/store.ts` |
| Only the latest import can be undone. Undo the newer import first. | Undo refused | Server |
| Another import of your shop is not finished. Finish or undo that import first. | Undo refused | Server |
| Other changes were being saved at the same time. Nothing was removed. Try the undo again. | Undo refused (UNDO_BUSY) | Server |
| This import cannot be undone in its current state. | Undo refused (NOT_UNDOABLE) | UI `messages.ts` |

## 8. Discard (`components/import/DiscardFlow.tsx`, `lib/import/ui/discard.ts`)

Offered on the imports list and in the header of the flow screen, only while the import is Choose columns or In review (the statuses `DELETE /api/import/[id]` accepts).

| Text | Where | Source |
|---|---|---|
| Discard | Button (list row, flow header) | UI `discard.ts` |
| Discard this import? | Confirmation title (the file name is shown under it) | UI `discard.ts` (owner's wording) |
| Its uploaded data and your answers are deleted. Nothing has been added to your customers or loans. | Confirmation text | UI `discard.ts` (owner's wording) |
| Keep the import · Discard import / Discarding… | Confirmation buttons | UI `discard.ts` |
| Import discarded. | Toast after a discard (the list refreshes; from the flow screen the page goes back to the list) | UI `discard.ts` |
| This import can no longer be changed. | Discard refused: it started importing meanwhile (NOT_OPEN; the server's body is generic) | UI `messages.ts` |
| This import was not found. It may have been discarded. | Discard refused: already discarded elsewhere (NOT_FOUND) | UI `messages.ts` |
| Close | After a refusal; closing re-reads the list or the import | UI |

## Messages for codes the server sends without its own text (`lib/import/ui/messages.ts`)

| Code | Text |
|---|---|
| NETWORK | No connection. Check the internet and try again. |
| UNAUTHORIZED | You are signed out. Sign in again. |
| NO_ACCOUNT | Your account is not set up yet. Reload the page. |
| ACCOUNT_SUSPENDED | Your account is suspended. |
| SUBSCRIPTION_REQUIRED | Importing needs an active subscription. |
| NOT_FOUND | This import was not found. It may have been discarded. |
| SERVER_ERROR (and any 5xx without a code) | Something went wrong on our side. Try again. |
| VALIDATION, INVALID_JSON | Something in this change is not valid. Check it and try again. |
| INVALID_FORM | The file could not be sent. Choose it again. |
| NO_FILE | Choose a file first. |
| CONFLICT | This import was changed somewhere else. The latest version is shown. (shown only when the change came from another tab or device; our own overlapping request reloads quietly) |
| NOT_OPEN, NOT_IN_REVIEW | This import can no longer be changed. |
| UNKNOWN_CUSTOMER | That customer was not found in your shop. Choose again. |
| ROW_NOT_FOUND | This row changed after the last update and is no longer here. |
| FIELD_NOT_ON_ROW | This value cannot be changed on this row. |
| NO_SUCH_QUESTION | This question was already answered or no longer applies. |
| NOT_A_CANDIDATE | This item can only go into one of the pledges listed. |
| LAST_ITEM | This is the pledge's only item. Exclude the pledge instead. |
| UNKNOWN_ITEM_TYPE | That item type is not in the list any more. Choose again. (the server sends the same text) |
| (any other) | Something went wrong. Try again. |

Server text shown as sent for: MAPPING_IN_PROGRESS ("Your columns are still being read. This can take up to a minute."), UPLOAD_LIMIT, FILE_TOO_LARGE, NO_DATA_ROWS, parser codes, BLOCKED, OTHER_IMPORT_FAILED, COMMIT_FAILED ("The import stopped. Nothing was lost."; the stored message from the read route is shown in its place), UNDO_BLOCKED, UNDO_BUSY, NOT_LATEST_IMPORT, OTHER_IMPORT_IN_PROGRESS, STAGE_TIMEOUT.
