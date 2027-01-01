# Budget model

Folders nest to any depth and only group categories. Categories are the
envelopes: the model and database call them `envelope`, and the screens call
them Categories. Only categories take transactions; folders do not.

## Names and hierarchy

Names are trimmed before storage and must contain 1 to 100 characters. Names
are unique per user, case-insensitively among sibling folders, within a folder for
categories, and across cards, accounts and tags in their respective name sets.
Top-level folders share one sibling set, and top-level categories share one
category set. Folder and category names use separate sets: a folder and
category may share a name under the same parent. Case-insensitive comparison
uses Unicode simple case folding; the data's license is in
[third-party-notices.md](third-party-notices.md).

A folder may move with its contents to another folder or the top level. It
cannot move into itself or a descendant. A category may move between folders
or to the top level. A folder must be empty to delete: neither child folders
nor categories may remain inside it.

Tree order is alphabetical, case-insensitive, with folders before categories
at each level. A category path joins its ancestors' names and its own name,
top level first, using ` › ` (one space, U+203A, one space). For example,
`Home › Food › Groceries`; a top-level category's path is just its name.
Paths and depth are derived from parent references, not stored separately.

## Cards

A card stores its unique name and issuer format. The format is `amex` or
`chase`, shown as American Express or Chase. It stores no mapping, date column
or sign rule. A card may store a default paying account and default tag,
both nullable. Record payment opens with these defaults and passes its selected
account and tag explicitly when saving a transaction. Changes in the payment
panel apply to that payment only. Cards are listed alphabetically,
case-insensitively.

## Storage and operations

The `folder`, `envelope`, `card`, `payee_mapping` and `transaction_note`
tables require a `user_id` referencing the auth user with deletion restricted.
Runs and run rows belong to their card's user. Reads and mutations are limited
to the owner's records; edits preserve ownership. Inserts take ownership from
the session, the authenticated MCP key or the explicit seed owner. Every
Settings page and server operation validates the session and current access
before accessing budgeting data. Database constraints enforce case-insensitive
name uniqueness, supported card formats and restrictive folder references.
Settings mutations validate ancestry within a transaction and serialize
hierarchy changes to prevent concurrent moves from creating a cycle.

Each card has at most one `run`, enforced by a unique card reference. A run
holds `uploaded_at`, `balance_cents`, optional `done_at` and a nullable, unique
`recorded_payment_id` referencing the ledger transaction. Deleting the payment
sets the link to null, allowing the same run to record again. A new upload
replaces the previous run and all its rows in one transaction; no run history
is retained. Reset and card deletion also remove the run and its link, while
the recorded payment and its lines remain in the ledger. Deleting a category
referenced by any ledger transaction line, run row, mapping or note is refused
without changing data. The error names an actual blocking use. Deleting an unused
category removes and logs its tag links.

A `run_row` holds its file-order position, calendar date, trimmed description,
signed `amount_cents`, `open` (initially false), optional envelope reference
and nullable `category_source` (`mapping` or `note`). Existing rows retain
their envelope and have no source after migration.
Only open rows contribute to the open total. Difference is the entered balance
minus that total. A card with no run is at Upload. Otherwise the step is
Reconcile while difference is nonzero, then Categorize while any open row lacks
an envelope, then Split ready, or Done once `done_at` is set. Cards figures are
read from one consistent database snapshot. Cards at Reconcile offer Continue to
Reconcile and Reset; cards at Categorize offer Continue to Categorize and Reset.
Cards at Split ready or Done offer View split, Upload export for the next run,
and Reset. Cards at Upload offer Upload export alone.

Reset asks for confirmation naming the card and explaining that its uploaded
transactions and progress will be discarded. Cancel preserves the run. Confirm
deletes the current run and all its rows in one transaction, including the
balance, open selections, category assignments and sources, and completion
state. The Cards row returns to Upload with empty figures. Card definitions,
folders and categories, saved payee mappings and transaction notes, and other
cards' runs and rows are preserved. Reset checks the session and current
access, shares the run and Settings transaction lock, and requires the
confirmed run ID to still be current. A stale or failed reset reports an error.

## Accounts, tags and ledger

A `budget_account` has a name, a kind (checking, savings or cash), at most
one tag, and an optional `minimum_balance_cents` value. The minimum is a
positive whole-cent amount when set. Existing accounts start with no minimum. It is separate from the authentication `account` table. Accounts have
no stored balance. A starting balance is an adjustment transaction. An account
cannot be deleted while it is referenced by either side of a ledger
transaction or by a card's default paying account.

Accounts shows each account's recorded balance, cleared balance, type, tag
and minimum, and the sum of all account balances. A balance below its minimum
shows the exact shortfall. Pending transactions count toward this comparison.
The minimum has no effect on balances, Available, envelopes, targets or fills.
Selecting an account opens Transactions with its account filter selected;
the filter includes either side of a transfer and may be changed or cleared.
Opening Transactions directly starts with all accounts.

Settings › Accounts adds, edits and deletes accounts using the same account
operations as MCP. The minimum can be set or cleared and a deletion requires
confirmation. A refused save or deletion leaves the account data unchanged
and preserves the form input with the reason.

Tags may be assigned to accounts and transactions, and multiple tags may be
linked to a category through `category_tag`. A card may also hold a default
tag. Removing a tag clears all account, card and transaction references and
category links in one database transaction. Each changed row is logged.

The ledger stores `ledger_transaction` rows with a primary account, calendar
date, payee, signed amount in whole cents, kind (expense, income, transfer or
adjustment), cleared status, notes, optional tag, source, optional source ID,
optional import fingerprint, and optional import batch. A transfer also names a distinct secondary account
and has no lines. Every other kind has one or more `transaction_line` rows
whose signed amounts must sum exactly to its amount. A line carries an optional
category. A missing category on a line leaves that amount in Available; a
specified category must exist. Each line belongs to its transaction.

On creation, an omitted transaction tag defaults to the primary account's
tag. An explicitly supplied tag is honored, and explicit null leaves the
transaction untagged. On edit, an omitted tag preserves the saved transaction
tag. Tag changes affect filtering and reporting only. Account and category
tags determine the tag breakdown of Available.

The combination of account, source and nonempty source ID is unique. Null and
empty source IDs are exempt. Source and source ID are immutable after saving.
The ledger is independent of uploaded card run rows. A reset, upload or
reconciliation does not create ledger transactions. Record payment on Split
creates one ledger transaction from the current split and links it to the run.

### Change log and batch undo

Each write to accounts, tags, folders, categories (including merges), category
links, card defaults, transactions (including their lines), import batches,
fills and Budget settings appends
a `change_log` entry with the owning user, actor kind and ID, timestamp,
optional batch ID, affected
entity and its before and after values. Actor kinds identify a user, MCP key,
import or system. A create has a null before value and a deletion a null after
value. The change and its log entry commit together under the shared budget
transaction lock. If logging fails, the write rolls back. The application does
not update or delete logs, and the database rejects row updates and deletes on
the change log. Folder and category entries use the entities `folder` and
`envelope`; a merge additionally uses `envelope_merge` to record the source,
target and before and after values of every moved mapping, note and card row.
Removed category tag links retain their own `category_tag` entries. Folder
and category changes from Settings or MCP make open import previews stale.

An `import_batch` groups transactions saved in one atomic operation. Invalid
members or duplicate source IDs refuse the entire batch. Undo removes the
batch's remaining transactions and logs each removal and the batch undo. The
batch record and logs are retained. Changing any member's amount, primary or
secondary account, date, kind or lines permanently makes the batch ineligible
for undo. Reverting that edit or deleting the changed member does not restore
eligibility. Changes to cleared status, notes, payee or tag, or deletion of an
otherwise unedited member, do not block undo. Attempts to undo an ineligible
or already undone batch change nothing.

### Calculated balances

All balances are calculated from one consistent ledger snapshot in whole
cents. They are never persisted.

- An account balance sums its signed transaction amounts. A transfer contributes
  its amount to the primary account and the opposite amount to the secondary
  account. Cleared balance applies the same rules to cleared transactions only.
- A category balance sums every transaction line and saved fill amount assigned
  to that category. Uncategorized transaction lines contribute no category amount.
- Overall Available is the sum of account balances minus the sum of category
  balances.
- Available for a tag is the balance of accounts carrying it minus the tag's
  share of category balances. A category carrying several tags is split equally
  in whole cents. Any remainder cents are allocated one at a time in
  alphabetical tag-name order, keeping their sign. For example, 101 cents
  over three tags yields 34, 34 and 33 cents; negative 5 cents yields
  negative 2, negative 2 and negative 1 cents.
- Untagged accounts and categories contribute to overall Available only.
  Transfers between tagged accounts move Available between those tags without
  changing the overall total.

Calculations use exact integer arithmetic before converting results to the
application's safe integer cents representation. An unrepresentable total is
reported as an error instead of rounded silently.

### Dated envelope targets

Each category can have any number of target revisions, identified by category
and effective calendar date. A target amount is a positive safe whole number
of cents. The cadence is monthly, semi-monthly, every three months, quarterly,
annual or goal. Each target may have a due date. A goal also stores a start
date, which defaults to the Chicago calendar day when set. Revising a goal
preserves its preceding goal's start date unless a new one is supplied. A
goal's start must precede its due date if it has one.

For a requested calendar date, the target in force is the latest revision
effective on or before the date. Setting a target on an existing effective date
replaces that revision. Removing a revision exposes the preceding one, if any.
Targets belong to their category's owner and category deletion removes and
logs its targets after the normal use checks. Target mutations and their
change-log entries commit together under the budget write lock.

Due dates and cycle starts are America/Chicago calendar dates. A recurring
due date rolls forward once it passes, anchored to its original day. Monthly,
three-month, quarterly and annual occurrences use the last day of shorter
months. Semi-monthly uses the anchor day and its partner 15 days away
(add 15 if the anchor day is 15 or earlier, otherwise subtract 15), clamped
to month end. The cycle starts at the preceding occurrence in that sequence.
A goal's due date stays fixed and its cycle begins on its stored start date.

Expected progress is the target amount multiplied by elapsed calendar days
in the cycle divided by total cycle days, rounded to the nearest cent and
clamped between zero and the target. The balance is on track when it meets
or exceeds expected progress and otherwise behind by the difference. Targets
without due dates have no expected amount or progress status. Expected
progress is calculated on read and is never stored.

### Envelope fills

A saved fill has an owner, a name, a calendar date, an optional income
transaction reference and positive whole-cent amounts for one or more
envelopes. Fill amounts increase the category balances and reduce overall
Available by exactly their sum. Accounts and cleared balances are unaffected.
Per-tag Available uses the same signed remainder allocation of each
category's entire balance, including fills. The Fill screen calculates the
difference between the before and after allocations, including hidden
envelopes.

Start a fill on Budget opens Fill at `/fill`. Pick an unused income transaction
or start by hand. A deposit supplies the initial name and date, and its
account's tag determines which envelopes appear first with prefilled
proposals. Other amounts start at zero. Manual fills start on the Chicago
calendar day with all amounts zero. Use proposals applies only to visible
untouched zero amounts. Editing the date selects the target revisions in
force on that date. Saving an inline target creates or replaces its revision
effective on the fill date immediately, and the proposal recalculates; an
amount the user changed is retained. Cancelling the fill keeps saved targets.

The owner-wide fills-per-month setting is a positive whole number, defaults
to two, and is available in Settings › Budget and MCP. At F fills per month
the calculated proposals are:

| Cadence | Proposal before the target cap |
| --- | --- |
| Monthly | Target ÷ F |
| Semi-monthly | Full target |
| Quarterly or every three months | Target ÷ (3 × F) |
| Annual | Target ÷ (12 × F) |
| Goal with due date | Remaining amount needed ÷ fills left |
| Goal without due date or envelope without a target | No proposal |

Fills left is F multiplied by months left, rounded down. Months left counts
whole calendar months anchored to the fill date (shorter months clamp to
their last day), then remaining days as a share of the next anchored month.
With fewer than one fill left, a dated goal proposes its entire remaining
amount. Positive proposals round up to whole cents and are capped so that
the envelope balance cannot exceed its target through a proposal.

Totals show assigned, remaining deposit money, and projected Available
overall and per tag. A negative tag warns with the shortfall and, when eligible
checking or savings accounts exist, a transfer from the tag with the most
Available left into the short tag. Only overall over-assignment blocks saving
for insufficient Available. The server validates the owner and references,
the name, date and positive amounts, ignoring zero amounts, and checks live
Available under the budget writer lock before committing the fill and log
entry together. Failed saves retain the draft on screen.

Each income transaction may start at most one fill. Editing the transaction
does not alter a saved fill. Deleting it or undoing its batch clears and logs
the fill's deposit reference, while the amounts remain. Deleting a fill via
MCP returns its amounts to Available and frees its deposit reference. A
category used by a fill cannot be deleted. Fill deletion, deposit link
clearing and setting changes commit with their change log entries. Balances
and proposals are calculated on read.

### Budget screen

Budget at `/` is the authenticated home page. It shows overall Available first,
then one card per tag with accounts less envelopes and shared/untagged category
notes. Negative Available includes its explanation. The category tree displays
full envelope balances, dated targets, progress bars and the green or amber
expected-progress tick when there is a due date. Folders total the visible
descendant envelopes. A tag filter retains matching categories at full balance
and the folders that contain them. Categories without targets show their balance
alone. An empty budget links to Settings to add categories. Cards is at
`/cards`, with the existing card workflow unchanged.

### Ownership and operations

New top-level accounts, tags, ledger transactions, batches, log entries,
fills and Budget settings require a `user_id` referencing an existing auth
user with deletion restricted. New account and tag names are
case-insensitively unique per user.
Transaction lines belong to their parent transaction; category tag links
belong to their tag's user. Server actions validate the current allowed
session and take the owner and user actor from it. Session-free database
operations take the owner and actor explicitly so trusted server callers can
use the same transaction and logging rules.

Account, tag, transaction, batch, fill and Budget setting reads and writes,
balance calculations and log reads are scoped to that owner. References to another user's new records
are treated as missing and no write is made. Category and card references, tag links and category balances are restricted to the caller's owner.

The demo seed truncates budget and ledger tables together, including the
change log and stored import previews, then loads synthetic card runs,
accounts, tags, card defaults, transactions, dated targets, an import batch and
a saved manual fill. Example Consulting remains an unused deposit.
Demo Split is ready to record a payment, with a default checking account and
tag. The seed preserves authentication and accepts only the loopback demo
development and test databases.

## MCP tools and safeguards

The stateless `/api/mcp` endpoint authenticates the current Bearer key. It
takes the owner and audit actor from that authentication, never from tool
arguments. Revoked keys and keys whose owners no longer have access
are refused. Read tools, including categories and balances, return only the
key owner's data. Writes use the same validated budget and ledger operations as
the application, restricted to the key owner's records. Foreign category or
card references are treated as not found on writes.
Budget and ledger mutations and their change-log records commit together under the
budget write lock. The audit actor is `mcp` with the key's ID, never the
credential or its hash. Unexpected database errors return fixed messages.

### Folders and categories

| Tool | Inputs and result |
| --- | --- |
| `add_folder` | `name`, `parentFolderId` (nullable). Creates a folder and returns `{ok: true, id}`. |
| `edit_folder` | `id`, `name`, `parentFolderId` (nullable). Renames and moves a folder with its contents. Returns `{ok: true}`. |
| `delete_folder` | `id`. Deletes an empty folder. Returns `{ok: true}`. Refused when the folder contains folders or categories. |
| `add_category` | `name`, `folderId` (nullable). Creates a category and returns `{ok: true, id}`. |
| `edit_category` | `envelopeId`, `name`, `folderId` (nullable). Renames and moves a category. Returns `{ok: true}`. |
| `delete_category` | `envelopeId`. Deletes an unused category and its tag links and targets. Returns `{ok: true}`. Refused when a transaction, fill, mapping, note or current card row uses it, or a linked tag is inaccessible. |
| `merge_category` | `sourceEnvelopeId`, `targetEnvelopeId`. Moves the source's mappings, notes and current card rows to the target and deletes the source. Returns `{ok: true}`. Refused when the source has any transaction, fill or target, or when both IDs name the same category. Refused when the source has inaccessible dependent records or tag links. |

All add and edit fields are required. Use a null parent or folder ID for the
top level. Names must be nonempty and at most 100 characters after trimming.
Names are case-insensitively unique among folders or categories of the same
kind at the same level. A folder cannot move into itself or its descendants.
Missing or foreign records or parents are refused as not found. Refusals use
the existing Settings validation messages where applicable.

A merge can't be undone. The target keeps its own name, folder, tags and
targets. The source's tag links are removed and logged. Current card rows
keep their open state and category source, and their runs keep the balance
and done state. Split totals reflect the moved rows under the target. All
moves, deletions and log entries commit together in one transaction.

### Envelope targets

| Tool | Inputs and result |
| --- | --- |
| `set_category_target` | `envelopeId`, `effectiveDate` (YYYY-MM-DD), `amountCents`, `cadence` (`monthly`, `semi-monthly`, `every-three-months`, `quarterly`, `annual`, `goal`), optional nullable `dueDate` and `startDate` (goals only). Creates or replaces the named dated revision. Returns `{ok: true}` or a refusal reason. |
| `remove_category_target` | `envelopeId`, `effectiveDate`. Removes exactly that revision. Returns `{ok: true}` or a refusal reason. |
| `get_category_targets` | Optional `envelopeId` and `asOf` (YYYY-MM-DD, defaults to Chicago today). Returns `asOf` and owner-scoped `categories`, each with its `envelopeId`, dated `history`, and the effective `target` or null. The target includes its calculated `progress` with resolved `dueDate`, `cycleStart` and `expectedCents`, all null without a due date. |

### Fills and Budget settings

| Tool | Inputs and result |
| --- | --- |
| `get_fills` | No inputs. Returns the owner's saved fills with ID, name, date, optional deposit ID and category amounts. |
| `delete_fill` | `id`. Deletes the fill, logs the deletion and returns its amounts to Available. Returns `{ok: true}` or a refusal reason. |
| `get_fills_per_month` | No inputs. Returns `{fillsPerMonth}`, defaulting to two. |
| `set_fills_per_month` | `fillsPerMonth`, a positive whole number. Stores and logs the setting; returns `{ok: true}` or a refusal reason. |

Fills are created from the authenticated Fill screen.

### Import and reconciliation

| Tool | Inputs and result |
| --- | --- |
| `preview_import` | `rows` in bank-export order, each using the transaction fields listed below. Returns an opaque `previewId` and one `rows` disposition per input, in input order, with status `added`, `skipped`, or `refused` and a reason. |
| `save_import` | `previewId`. Saves the preview's added rows in one batch and returns its `batchId` and `transactionIds`. An already consumed or all-skipped preview returns null batch ID and an empty transaction list. |
| `undo_batch` | `batchId`. Removes remaining members and records undo, or returns the existing ledger refusal reason. |
| `check_balance` | `accountId`, `bankBalanceCents`. Returns the account's calculated cleared balance, bank balance and `differenceCents` (cleared balance minus bank balance). Amounts and differences must fit safe whole-cent integers. |
| `set_transaction_cleared` | `id`, `cleared` (boolean). Updates only the cleared status, under the ledger write lock. |

An agent parses the export before calling the tools. Preview validates each
row independently, writes no ledger or change-log entry, and persists the
normalized added rows in an owner-scoped `import_preview`. Save uses that
stored payload and compares the owner's append-only change-log count with
the preview's count under the same lock. Any intervening entry for that owner
refuses the entire save; a new preview is required. Save consumes the preview
in the same database transaction as the batch and clears its row payload.
A repeated or concurrent save cannot add another batch.

Duplicate detection checks the account/source/source-ID identity and the
import fingerprint, including earlier accepted rows in the same preview.
A fingerprint identifies the account, calendar date, signed cents, payee
(the export description), and the occurrence ordinal among identical rows
in the export. Preserve export order so multiple legitimate rows with the
same date, amount and description remain distinct. Matching existing batch
rows without fingerprints are counted for compatibility with earlier
imports. Fingerprints do not change when the transaction is edited.
Manual transactions without batch or fingerprint metadata are not matched
by fingerprint. A source ID match still skips an existing transaction.
Undo or deletion removes that transaction's duplicate identity.

### Transaction entry

| Tool | Inputs |
| --- | --- |
| `add_transaction` | Transaction fields below. Returns the created transaction ID. |
| `edit_transaction` | `id` and the transaction fields below. |
| `delete_transaction` | `id`. |

Transaction inputs include `accountId`, `kind` (`expense`, `income`,
`transfer`, or `adjustment`), `date` (YYYY-MM-DD), `payee`, signed
`amountCents` in whole cents, `source`, and `lines`. Each line has
`envelopeId` (category ID or null) and signed `amountCents`. Optional
fields are `otherAccountId`, `sourceId`, `cleared`, `notes` and `tagId`.
Transfers require the other account and empty lines. For edits, `source`
may be omitted and both source fields preserve their immutable identity
unless explicitly supplied with the same values. Source is required when
adding or previewing. Omitted and explicit null tags follow the ledger's
existing default rules.

### Setup

| Tool | Inputs |
| --- | --- |
| `add_account` | `name`, `kind` (`checking`, `savings`, or `cash`), optional `tagId` (ID or null) and `minimumBalanceCents` (positive safe whole cents or null). |
| `edit_account` | `id`, `name`, `kind`, optional `tagId` and `minimumBalanceCents`. Omission preserves the saved minimum; null clears it. |
| `delete_account` | `id` of an unused account. |
| `add_tag` | `name`. |
| `edit_tag` | `id`, `name`. |
| `delete_tag` | `id`. Deletes the tag and clears its assignments; refuses foreign category or card links. |
| `set_account_tag` | Account `id`, `tagId` (ID or null). |
| `set_category_tag` | `envelopeId`, `tagId`, `assigned` (boolean). |
| `set_card_defaults` | Card `id`, `accountId` and `tagId` (each an ID or null). |

Ledger validation and reference restrictions apply to these operations.
Validation errors preserve the ledger refusal reason, and a missing record
returns a not-found error. Successful settings, edit, delete, cleared-status
and undo operations return `{ "ok": true }`.

### Card uploads

| Tool | Inputs and result |
| --- | --- |
| `get_cards` | No inputs. Returns the key owner's cards, each with `id`, `name`, `format`, `defaultAccountId`, `defaultTagId` and `upload`. |
| `get_card_upload` | `cardId`. Returns the same card fields and `upload`, plus `rows` and `categoryTotals`. |
| `upload_card_export` | `cardId`, `csv` (export text), `balanceCents`, `expectedRowCount`, `expectedChargesCents`, `expectedCreditsCents`, and `replacesUploadId` (an ID or null). Returns `{uploadId, rowCount}`. |
| `set_card_rows_open` | `cardId`, `rowIds`, `open` (boolean). Returns `{ok: true}` after saving every selected row together. |
| `set_card_rows_category` | `cardId`, `rowIds`, `envelopeId`, optional boolean `remember` (defaults to false). Returns `{ok: true}` after assigning every selected open row together. |

The `upload` object contains `id`, `uploadedAt` (ISO timestamp), `balanceCents`,
`openTotalCents`, `differenceCents`, `step` and `paymentRecorded` (boolean).
Without an upload it is null, and the detail tool returns empty row and category
total lists. Each row contains `id`, `date` (YYYY-MM-DD), `description`,
`amountCents`, `open`, `envelopeId` (nullable), and `categorySource` (mapping,
note or null). Rows follow Reconcile order. Each category total has
`envelopeId` and `amountCents`; only open rows contribute, and zero totals are
omitted as in Split.

An upload converts the Amex or Chase export with the card's saved format and
the app's usual mapping and note rules, with all rows initially closed. The
caller supplies the expected converted row count, sum of positive charges and
sum of negative credits (zero if none), all amounts in whole cents. Supply null
for `replacesUploadId` only when there is no current upload. Supply its exact ID when replacing it. The export text, file name and extra columns are never stored or logged.

Upload refusals are tool errors:

- `Record not found.` for a missing or foreign card.
- `Current upload does not match replacesUploadId.` if the replacement
  precondition fails, including supplying an ID when no upload exists.
- `Export totals do not match.` followed by all expected and actual row counts,
  charge cents and credit cents when any differ.
- `Export columns do not match the card format.` for wrong columns.
- `Export contains no rows.` for an empty export.
- `Export row <number> cannot be read.` for a bad row (data row number).
- `Balance must be a safe whole number of cents.` for an invalid balance.
- `Export exceeds 1047552 UTF-8 bytes.` for text beyond `MAX_EXPORT_BYTES`.

Missing or foreign cards or categories, an empty selection, and a row outside
the current upload are refused as `Record not found.`. Category assignment
also refuses a selection containing a closed row. Remember creates or updates
payee mappings using the same Categorize rules. Without it no mapping changes.
All validation and changes to an upload are atomic, and a refusal leaves the
existing upload unchanged. A successful row save clears its done state and
preserves any recorded payment. Recording a payment is done in the app, on
Split. The card upload and row tools do not write ledger transactions or
change-log entries.

### Read tools

- `get_accounts`, `get_categories`, `get_tags`, `get_balances`, and
  `get_batches` return accounts, the category tree, tags, calculated balances
  and batch records, respectively. `get_accounts` includes each account’s
  `minimumBalanceCents`, which is null when unset.
- `get_transactions` returns complete transactions; optional `accountId`
  matches either transfer account, `from` and `to` are inclusive calendar
  dates, `categoryId` matches any line and `tagId` matches the transaction.
  Multiple supplied filters are combined.

## Reconcile

Loading an export opens `/cards/<card id>/reconcile`. Rows show most recent first:
calendar date descending, then file-order position ascending within a day. The
screen initially shows 10 rows; Load more reveals the next 10 without changing
ticks. The open total includes every open row, including rows not yet shown.

Each tick or untick is saved as made. The screen updates its open total and
difference immediately, and reloading restores the saved ticks. The app proposes
no open set; payments and credits are ordinary rows. Edit changes the card balance,
and Done saves it using the same decimal forms as Upload, without changing ticks.
Invalid balances save nothing. Failed saves show an error; a failed tick returns
to its saved value.

Continue to categorize is enabled only when the difference is zero and links to
`/cards/<card id>/categorize`. A card without a run opens Upload, and an unknown
card returns 404. All reads and writes check the
server session and access; writes resolve the current run from the card id
and share the Upload and Settings transaction lock.

## Categorize and Split

Categorize lists only open rows, in Reconcile's date and position order. Every
open row needs a category before continuing to `/cards/<card id>/split`. Each
choice saves immediately. The searchable picker matches the category path
case-insensitively, with top-level categories first and no group heading;
folder-path groups follow Settings tree order, including parents before children.

Bulk assignment by hand is supported on Categorize. Ticks apply only to the
current page and clear on reload. The header checkbox selects all open rows in
the run. One choice in the bulk bar sets or replaces the category on every
selected row in one transaction. The operation checks that the category exists
and every selected row is open in the card's current run before writing. If any
check fails, it saves nothing and leaves the rows ticked for retry. A successful
save clears `done_at` even when the categories already match, and clears the
ticks. Both single and bulk pickers offer an opt-in Remember checkbox, off
each time the picker opens. With Remember selected, a choice also saves a
payee mapping for each distinct normalized stored description, skipping blank
descriptions. It updates the sole longest matching mapping if one exists;
otherwise it saves the full stored description as the match text. The bulk
operation evaluates descriptions against the mappings present at the start of
the save. The category and mapping changes commit together.

An imported assignment displays From mapping or From note on Categorize. A
successful manual choice clears its source even when the category is unchanged.
That source remains cleared after reload. Categorize remains reachable for
review when automatic assignments make the run Split ready.

Split shows the current balance and sums only open rows per category, omitting
zero sums. Categories follow Settings tree order, with folders before categories
at each level and case-insensitive alphabetical order. Total is the sum of the
listed amounts. Copy all writes one line per listed category to the clipboard:
category path, a tab, then a plain signed decimal such as `84.12` or `-25.45`,
joined by newlines, with no total line. Entry in Goodbudget stays manual.

Record payment opens a panel with the card's default paying account, default
tag and today's date in America/Chicago. Checking and savings accounts are
eligible; a cash account is not a valid default. The user may select a different
account, date or tag without changing card settings. Recording requires an
owned account, an owned tag or no tag, a positive split total, the card's
current run at Split ready or Done, and no existing payment link. Refusals and
failed saves leave the form values available for retry.

The payment is an uncleared expense with source `card_payment` and payee
`<card name> payment`. Its signed amount is the negated split total and each
line is the negated nonzero category sum; a refund category therefore has a
positive ledger line. The transaction, its lines, its creation change-log entry
and the run's `recorded_payment_id` commit together under the budget writer lock.
The run and ledger retain separate lifecycles. Recording does not change
`done_at`; changing the split later does not change the saved payment.

The linked payment's current amount, account, date, line count and tag replace
the form, along with the original creation time from the change log and a link
to Transactions. Edit or delete the payment in Transactions. Edits appear on
Split when it reloads; deletion clears the run link automatically. Upload
replacement and Reset preserve the payment and allow the next run to record a
new one.

Mark entered in Goodbudget sets `done_at` only when the rendered run is still
the card's current run and is Split ready, then returns to Cards. Done retains
Split, Copy all and Back to categorize and hides the completion action. A
successful category, tick or balance operation clears `done_at`, including a
save of an unchanged value. Unticking retains the row's category while excluding
its amount from Split. Replacing the upload starts a new run.

Both pages check the server session and access, return 404 for an unknown
card, and redirect a card without a run to Upload. Categorize redirects a
nonzero difference to Reconcile. Split redirects a nonzero difference to
Reconcile and uncategorized open rows to Categorize. Category saves resolve the
current run on the server and accept only its open rows and existing envelopes.
Completion uses the rendered run ID only as a precondition. All writers share
the transaction lock with Upload and Settings.

## Mappings and notes

A `payee_mapping` stores match text and an envelope reference. Mappings are
created through Remember on Categorize; Settings > Mappings lists them with
category paths and permits editing or deleting each. Match text cannot be blank
or duplicate another mapping after normalization.

A `transaction_note` stores payee text, signed integer cents, a calendar date
and an envelope reference. Settings > Notes lists notes and permits adding,
editing or deleting them. Payee text cannot be blank, the date must be a valid
calendar date, and the amount uses Upload's decimal grammar. Refunds are
negative. Both kinds of rule apply to every card. Editing or deleting rules
does not change already-loaded assignments. Their category foreign keys are
restrictive.

On a valid import, both rule text and row description are Unicode case-folded,
trimmed and have runs of whitespace collapsed to a single space for substring
matching. Stored transaction descriptions retain their original converted text.

Notes have precedence. Each note is eligible for a row if text matches, the
signed amount equals the row's cents exactly, and the dates are at most three
calendar days apart. Candidates are matched globally by closest date first,
then longest normalized text, then row file order. Each note can fill one row
and each row can take one note. Tied eligible notes naming different categories
leave that row uncategorized for the entire import, without consuming those
notes or falling back to a mapping. Tied notes naming the same category use a
stable note-ID tie breaker. Notes are retained and become eligible again on
every replacement import.

Rows without an available note take the longest matching mapping unless the
longest matches tie across different categories, in which case the row stays
uncategorized. Rows with no match stay uncategorized. The imported envelope
reference and source are stored for every assigned row, even when the row is
not open. The import calculation and replacement use the same transaction
lock as manual assignments and rule mutations.

## Issuer exports

Files are parsed in memory and never saved. The Amex transformer requires
`Date`, `Description` and `Amount`; Chase requires `Transaction Date`,
`Description` and `Amount`. Headers are trimmed, a leading byte-order mark is
ignored, and extra columns are discarded. In particular `Card Member`,
`Account #`, receipt, category and memo values never enter run storage.

CSV quoting preserves commas and quoted newlines. Blank data records are
skipped, descriptions are trimmed, and dates must be real `MM/DD/YYYY` calendar
dates. Decimal amounts become whole cents: charges are positive and payments
or credits negative. Amex keeps its issuer sign; Chase reverses it. A transformer
returns converted rows, columns_mismatch, no_rows, or bad_row with the data-row
number. Its output contains only date, description, signed cents and position.

The Upload preview shows the first five converted rows. Loading always checks
the server session and re-parses the original file using the card's stored
issuer format. Invalid files or balances leave the existing run unchanged.
Loading and Settings mutations share a transaction lock so card changes and
replacement cannot conflict. The file name and original file are not persisted.

Migrations remain compatible with the previous deployment and run explicitly.
The sponsor takes a manual Neon snapshot and runs the production migration
before merge, following
[deployment.md](deployment.md). Builds and deployments never run migrations.
