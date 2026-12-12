# Budget model

Folders nest to any depth and only group categories. Categories are the
envelopes: the model and database call them `envelope`, and the screens call
them Categories. Only categories take transactions; folders do not.

## Names and hierarchy

Names are trimmed before storage and must contain 1 to 100 characters. Names
are unique case-insensitively among sibling folders, within a folder for
categories, and across cards. Top-level folders share one sibling set, and
top-level categories share one category set. Folder and category names use
separate sets: a folder and category may share a name under the same parent. Case-insensitive
comparison uses Unicode simple case folding; the data's license is in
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
or sign rule. Cards are listed alphabetically, case-insensitively.

## Storage and operations

The `folder`, `envelope` and `card` tables carry no owner column. Every
Settings page and server operation validates the session and current allowlist
before accessing budgeting data. Database constraints enforce case-insensitive
name uniqueness, supported card formats and restrictive folder references.
Settings mutations validate ancestry within a transaction and serialize
hierarchy changes to prevent concurrent moves from creating a cycle.

Each card has at most one `run`, enforced by a unique card reference. A run
holds `uploaded_at`, `balance_cents` and optional `done_at`. A new upload replaces
the previous run and all its rows in one transaction; no history is retained.
Deleting a card cascades to its run and rows. Deleting a category referenced by
any run row is refused without changing data.

A `run_row` holds its file-order position, calendar date, trimmed description,
signed `amount_cents`, `open` (initially false) and optional envelope reference.
Only open rows contribute to the open total. Difference is the entered balance
minus that total. A card with no run is at Upload. Otherwise the step is
Reconcile while difference is nonzero, then Categorize while any open row lacks
an envelope, then Split ready, or Done once `done_at` is set. Cards figures are
read from one consistent database snapshot. Cards at Reconcile offer Continue to
Reconcile; cards at Categorize offer Continue to Categorize. Cards at Split ready
or Done offer View split plus Upload export for the next run. Cards at Upload
offer Upload export.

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
server session and allowlist; writes resolve the current run from the card id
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
ticks. The user chooses the category for each assignment.

Split shows the current balance and sums only open rows per category, omitting
zero sums. Categories follow Settings tree order, with folders before categories
at each level and case-insensitive alphabetical order. Total is the sum of the
listed amounts. Copy all writes one line per listed category to the clipboard:
category path, a tab, then a plain signed decimal such as `84.12` or `-25.45`,
joined by newlines, with no total line. Entry in Goodbudget stays manual.

Mark entered in Goodbudget sets `done_at` only when the rendered run is still
the card's current run and is Split ready, then returns to Cards. Done retains
Split, Copy all and Back to categorize and hides the completion action. A
successful category, tick or balance operation clears `done_at`, including a
save of an unchanged value. Unticking retains the row's category while excluding
its amount from Split. Replacing the upload starts a new run.

Both pages check the server session and allowlist, return 404 for an unknown
card, and redirect a card without a run to Upload. Categorize redirects a
nonzero difference to Reconcile. Split redirects a nonzero difference to
Reconcile and uncategorized open rows to Categorize. Category saves resolve the
current run on the server and accept only its open rows and existing envelopes.
Completion uses the rendered run ID only as a precondition. All writers share
the transaction lock with Upload and Settings.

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

Migrations are additive and run explicitly. The sponsor takes a manual Neon
snapshot and runs the production migration after merge, following
[deployment.md](deployment.md). Builds and deployments never run migrations.
