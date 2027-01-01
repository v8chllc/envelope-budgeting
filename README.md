# Envelope Budgeting

A personal envelope-budgeting web app.

The app provides magic-link and optional Google sign-in, MCP key onboarding, MCP read and write access,
a server session gate, Budget showing envelope balances against dated targets, Settings for a folder/category tree and cards, issuer-export Upload, a Cards screen showing each
card's latest run, Reconcile with saved ticks and an editable balance, Categorize
with saved category choices and optional remembered payee mappings, and a Split
to enter manually in Goodbudget. Imports fill categories from saved notes and
mappings, with source labels on Categorize. Settings manages both kinds of rule.
Categories are envelopes; cards store a name and an Amex or Chase issuer format.
The code is public; the data is not. Fixtures and examples use made-up values.

## Local setup

Install [mise](https://mise.jdx.dev/) and Docker with Compose. Node 24.19.0 and
pnpm 11.21.0 are pinned in `mise.toml`.

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile
docker compose up -d --wait
cp .env.example .env.local
```

Edit `.env.local` locally. Replace `BETTER_AUTH_SECRET` with a unique random
secret of at least 32 characters that does not start with `replace-` (for
example, generate one with `openssl rand -base64 32`). Keep the local URLs,
Mailpit mode and loopback host settings. Use a made-up address such as
`owner@example.invalid` in `OWNER_EMAILS` for development. A missing or
blank owner list admits nobody; `*` is invalid.

Export the local environment before running database commands; Next.js loads
`.env.local` itself, while Drizzle reads the shell environment:

```sh
set -a
. ./.env.local
set +a
mise exec -- pnpm db:migrate
mise exec -- pnpm dev
```

Open `http://localhost:3000/sign-in`. Mailpit's inbox is at
`http://127.0.0.1:8025`. PostgreSQL is at `127.0.0.1:54330`, with separate
`envelope_budgeting_dev` and `envelope_budgeting_test` databases. SMTP uses
`127.0.0.1:1025`. Local mail stays in Mailpit; it does not reach real recipients.
The `.env.example` credentials are disposable local placeholders only.

## Checks and migrations

With the local environment exported and Compose running:

```sh
mise exec -- pnpm lint
mise exec -- pnpm typecheck
mise exec -- pnpm test
DATABASE_URL="$TEST_DATABASE_URL" mise exec -- pnpm db:migrate
mise exec -- pnpm test:integration
env -u NODE_ENV mise exec -- pnpm build
mise exec -- pnpm db:generate
git status --porcelain drizzle/
```

`test` runs unit and rendering tests. `test:integration` requires the local test
database, exercises the actual auth handler and exported server page/action
paths, and clears authentication tables in that disposable database. It fails
when `TEST_DATABASE_URL` is missing or not the loopback test database. Tests
never contact Resend, Neon or Vercel. Browser end-to-end journeys exercise the
seeded Budget screens, Cards, Upload through Split, and Reset using Chromium and Mailpit.

Commit generated migrations with schema changes. Regeneration must leave
`drizzle/` unchanged. A build works without production settings
and never migrates a database. CI runs the same install, lint, type, unit,
migration, integration, browser and build commands on pull requests and pushes
to `main`.

## Demo budget and browser journeys

With Compose running and the local environment exported as above, migrate the
development database and load a made-up budget:

```sh
mise exec -- pnpm db:migrate
mise exec -- pnpm seed:demo
mise exec -- pnpm dev
```

The seed **replaces all local demo budget and ledger rows**, including the
change log, and preserves sign-in users and sessions. It truncates the related budget
tables together before creating synthetic data. It resolves the configured
synthetic owner address on the reserved `.invalid` domain and creates its
user if missing. It accepts only the loopback `envelope_budgeting_dev` or `envelope_budgeting_test` database.
Sign in at http://localhost:3000/sign-in with the configured synthetic address
and follow the link in Mailpit at http://127.0.0.1:8025. Each default seed
creates a fresh random MCP key for the demo owner without printing it. To
exercise onboarding with no key, use the same loopback configuration and run:

```sh
mise exec -- pnpm seed:demo --without-key
```

This option removes the demo owner's current key, if present. Other users'
keys and all sign-in sessions are preserved.

The seeded Cards screen at `/cards` contains:

- Demo Upload — Upload, with no run.
- Demo Reconcile — Reconcile, with an unreconciled balance.
- Demo Categorize — Categorize, with uncategorized open rows.
- Demo Split — Split ready, with two categorized open rows and a default paying account.
- Demo Done — Done, with a completed split.

The demo also contains made-up accounts, tags and card defaults. Transactions
shows seven ledger transactions, including an adjustment, a transfer and a
three-transaction import batch. Budget includes the saved Example earlier fill
and the unused Example Consulting deposit, ready for Start a fill. Run the
seed again to restore the original demo content.

To inspect Fill, choose **Start a fill** on Budget, select Example Consulting,
edit the Supplies target, then raise an amount past Available. Start by hand
and filter to biz for the manual fill state. Settings › Budget has the
fills-per-month setting.

To run the browser suite, use the disposable test database and local Mailpit:

```sh
DATABASE_URL="$TEST_DATABASE_URL" mise exec -- pnpm db:migrate
mise exec -- pnpm exec playwright install chromium
mise exec -- pnpm test:e2e
```

The suite replaces the test budget, starts its own development server on
127.0.0.1:3100, and signs in using `owner@example.invalid` through Mailpit.
Setup exercises both seeded-key sign-in and keyless onboarding and replacement.
The remaining browser journeys use the resulting session, including recording
Demo Split as a payment, viewing it in Transactions and filling envelopes
from Example Consulting. Ensure the selected application port is free before
running the suite. When running alongside another checkout, set `E2E_APP_PORT`,
`E2E_MAILPIT_SMTP_PORT` and `E2E_MAILPIT_HTTP_PORT` to the isolated
loopback ports, and set `TEST_DATABASE_URL` to the isolated test database.
CI runs the same browser suite beside Postgres and Mailpit.

## Connect Claude Code

Sign in using an allowed address. If you have no MCP key, the app redirects
to onboarding. Choose **Create key**, copy the key or the ready-made Claude
Code command, and choose **I’ve saved my key** to continue.

The following example uses a placeholder and the production app origin.
Use the configuration displayed by your app for its actual origin.

```sh
claude mcp add --transport http envelope-budgeting \
    https://budget.v8ch.com/api/mcp \
    --header "Authorization: Bearer YOUR_MCP_KEY"
```

Save the key privately. The app displays it once and stores only its hash.
Claude Code saves the connection locally by default. Avoid putting real keys
in a shared configuration, repository, terminal logs or screenshots.

In Claude Code, open `/mcp` to check the connection, then ask it to list your
accounts or summarize transactions. The server includes these read-only tools:

- `get_accounts`, `get_categories`, `get_tags`, `get_balances`, `get_batches`, `get_category_targets`,
  `get_fills`, `get_fills_per_month`
- `get_cards` and `get_card_upload` (with `cardId`) read cards, current upload status, rows and category totals.
- `get_transactions` with optional `accountId`, inclusive calendar dates
  `from` and `to`, `categoryId` (any transaction line), and `tagId` filters.

Account, tag, batch, transaction, category and balance reads use the key owner's data.
Amounts and balances are in whole cents. The server also supports transaction
imports, reconciliation, entry and setup, including folder and category
management, category merging and working card uploads through Split ready.
Record card payments in the app. See the [MCP tools and safeguards](docs/budget-model.md#mcp-tools-and-safeguards).

Open **Settings › Claude** to see when the key was created and last used.
Choose **Replace key** and confirm to revoke the old key immediately. Copy the
new configuration before selecting **Done**. Remove the existing Claude Code
connection with `claude mcp remove envelope-budgeting` in the same scope, then
add the connection using the new configuration.

To inspect the onboarding and replacement screens, run the local demo seed
with `--without-key`, sign in through Mailpit, create and save the key, and
replace it in Settings › Claude.

## Inspect Budget

Run the local demo seed, sign in through local Mailpit, and open Budget at `/`.
Compare with Figma frames 10–10c (the fill button is outside this feature).

1. The overall and tag Available cards show their calculations. Groceries is
   shared between biz and personal, Supplies belongs to biz, and Travel is
   untagged. Groceries shows on track, Dining behind, Supplies no due date and
   Travel no target.
2. Select **biz** in the Tag filter. Groceries remains at its full balance;
   Food totals only its visible Groceries descendant. Select All tags.
3. Open Transactions, edit **Starting balance** and set both Amount and
   Line 1 amount to `-1000.00`. Save and return to Budget. The overall and
   personal Available cards are negative and display their explanations.
   Restore both amounts to `1500.00` on Transactions and Save.
4. To inspect the empty state while preserving account balances and the
   synthetic signed-in user, run the following only against the disposable
   local Compose development database:

   ```sh
   docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U envelope_budgeting -d envelope_budgeting_dev <<'SQL'
   BEGIN;
   UPDATE transaction_line SET envelope_id = NULL;
   UPDATE run_row SET envelope_id = NULL, category_source = NULL;
   DELETE FROM fill;
   DELETE FROM category_tag;
   DELETE FROM envelope_target;
   DELETE FROM payee_mapping;
   DELETE FROM transaction_note;
   DELETE FROM envelope;
   DELETE FROM folder;
   COMMIT;
   SQL
   ```

   Reload Budget. Available cards still show account balances, and the empty
   state links to Settings and describes setting targets through Claude.
   Run the demo seed again to restore all fixtures.

The Budget browser journey reaches these states on the disposable test
database. Visual acceptance is a sponsor judgement before merge.

## Inspect Transactions

Run the demo seed and sign in through local Mailpit as above. Use the
Transactions link in the top bar.

1. Compare the list with Figma frame **12 Transactions**. Choose Business
   Checking in Account, then All accounts. Set From and To to December 18,
   2026, and clear both dates to restore the list.
2. Open Batch 1 on Example Corner Market (−$62.40). Compare the batch summary
   with **12b Transactions: import batch**. Select Undo batch, inspect the
   confirmation against **12d**, and Cancel.
3. Edit Example Corner Market. Compare with **13 Transactions: editing**.
   Enter `-65.40` for Amount and Save. Compare the mismatch alert with
   **13a**, then enter `-51.40` in the first line (leave the second at
   `-14.00`) and Save. The row now shows −$65.40.
4. Select Undo batch and confirm. Compare the refusal with **12c**.
   The three imported transactions and corrected amount remain. Clear the
   batch filter.
5. Edit Example Transfer and compare with **13b**. Its other account is
   Business Checking; the form has no split lines. Change the amount to
   `-305.00` and Save. Reload to see both persisted edits.
6. Edit each remaining synthetic transaction and choose Delete, then
   Confirm delete. Compare **12a Transactions: none yet**. Go to Cards.
   Running the demo seed again restores the original ledger and card states.

The browser suite covers these paths on the disposable test database.
Visual acceptance remains a sponsor judgement before merge.

## Session-free database operations

Server-side Node scripts can import `src/server/budget-operations-db.ts`,
`src/server/run-operations-db.ts` and `src/server/category-rules-db.ts` without a
browser session. Run scripts with the pinned toolchain and the server export
condition:

```sh
mise exec -- node --conditions=react-server --import tsx path/to/script.mts
```

Export the local server configuration as described above before calling database
operations.

## Seed categories

Run the one-time category seed with the pinned toolchain and
`DATABASE_URL` and `CATEGORY_SEED_USER_ID` (an existing user ID) supplied in the
shell environment. For local use, start Compose, migrate the local database as described above, and export a CSV to a path
outside the repository:

```sh
mise exec -- pnpm seed:categories /path/outside-the-repository/categories.csv --dry-run
mise exec -- pnpm seed:categories /path/outside-the-repository/categories.csv
```

The CSV has no header. Only its first column is read; blank values and `.` are
skipped. Colon-separated prefixes become folders and the final segment becomes
a category. The command validates all rows before inserting anything, refuses
when any folder or category already exists, and prints the tree and counts.
`--dry-run` performs the same validation and refusal checks without writing.
Keep the CSV outside the repository and delete it after use.

Production seeding is a separate step after merge, performed by the sponsor or
a delegate with a privately supplied `DATABASE_URL` using `sslmode=verify-full`:

1. Export the workbook's `Categories` tab as CSV outside the repository.
2. Run `mise exec -- pnpm seed:categories <path> --dry-run` against production
   and read the printed tree.
3. Create a Neon backup branch.
4. Run `mise exec -- pnpm seed:categories <path>` without `--dry-run`, then
   delete the CSV.

## Inspect the sign-in states

Run `pnpm dev` through mise and open `/sign-in` in a signed-out browser:

1. **Form:** reload `/sign-in` to see the initial form.
2. **Link sent:** enter a valid synthetic address and submit. An accepted
   request displays the link-sent message whether or not that address is in
   the owner list or invitations. For an allowed address, open its message in Mailpit and use
   the link to reach Budget; sign out to return.
3. **Send failed:** from the same browser, submit six times within 60 seconds.
   The sixth request receives HTTP 429 and displays the send-failed message.
   The field and submit button remain visible. Wait for the limit window to
   expire before further sign-in requests.

4. **Sign-in error:** open `/sign-in?error=example` and check that one generic
   error appears and the email form remains usable.
5. **Google option:** set both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   to made-up values in the local environment, restart the app and open
   `/sign-in` at desktop and phone widths. Both methods should appear and
   be keyboard accessible. Use the browser suite for the Google start
   journey, which intercepts the provider navigation. Do not submit synthetic
   credentials to Google. Remove either value and restart to hide the button.

Google integration tests substitute synthetic provider responses locally. The
[deployment guide](docs/deployment.md#google-sign-in--sponsor-only) covers
real provider setup, which is the sponsor's responsibility.

Compare these states with the sign-in design. Rendering tests verify the
exact text; visual design acceptance is a sponsor judgement before merge.

## Inspect Settings

Use the local setup above with synthetic values such as `owner@example.invalid`.
Run the committed migrations against the local development database, then start
`mise exec -- pnpm dev`. Never use production data for inspection.

1. Open `/sign-in`, request a link for the configured synthetic owner
   address, and follow its message in the local Mailpit inbox. Budget
   has the shared top bar, including Sign out.
2. Choose **Settings**. `/settings` also redirects to `/settings/categories`.
   With no budgeting rows, the Categories empty state appears. Choose **Top
   level**, enter `Food`, and choose **Add folder**. Add another top-level
   folder, `Business`.
3. Choose `Food` in **In folder** and add the `Archive` folder, then add the
   `Groceries` and `Dining` categories. Add a top-level `Hosting` category.
   The tree reads Business, Food, Archive, Dining, Groceries, Hosting, with
   Archive, Dining and Groceries indented. The folder selector lists Top level,
   Business, Food and Food › Archive.
4. Choose **Edit** on Food. Its folder choices exclude Food and Food › Archive.
   **Cancel** leaves it unchanged. Edit Groceries to rename it or move it to
   Business, then **Save**. Edit again to move it back. Adding a second `food`
   folder at top level shows the duplicate error inside the add form. Deleting
   Food while it holds rows shows the nonempty-folder error inside its edit
   form. Cancel closes that form. An empty folder or a category can be deleted.
5. Choose the Settings **Cards** tab. With no cards, the Cards empty state
   appears. **Add card** opens Name and Issuer format fields. Save synthetic
   cards such as `Example Amex` with American Express and `Example Chase` with
   Chase. Edit a card to change its name or issuer format; Cancel discards the
   edit, and Delete removes the card. A duplicate name shows its error inside
   the card form.
6. Compare `/settings/categories` and `/settings/cards` with Figma frames
   **6 Settings: Categories** and **7 Settings: Cards**. Check the heading,
   tabs, exact copy, tree/table spacing and shared top bar. The Cards link in
   the top bar goes to Cards at `/cards`.
7. Sign out. `/settings`, `/settings/categories` and `/settings/cards` redirect
   to `/sign-in`, which has no top bar.

The integration tests reach these pages through real synthetic sessions and
operation-created rows; rendering tests cover the copy, ordering, form states
and alerts. Visual acceptance is a sponsor judgement before merge. Settings
requires the budgeting migration; the production procedure is in
[deployment.md](docs/deployment.md).

## Invite people and manage access

Sign in as a configured owner, then open **Settings › Users**. Every person
has a separate budget. Owners can invite an address, send the invitation again
or cancel it before the person signs in. The invitation links to the sign-in
page; the recipient signs in with Google or an email link using the invited
address and completes the existing
MCP key onboarding. A new person starts with an empty budget.

An active person's access can be turned off after confirmation. This ends
their sessions, invalidates sign-in links and refuses their MCP key, while
retaining their budget and key. Turning access on allows a fresh sign-in and
restores their existing MCP key. The owner sees status and sign-in dates,
including an explicit “Not recorded” when no sign-in has been recorded.
If invitation delivery fails, the invitation stays in the list and can be
sent again. Configured owners have no management actions.

For local inspection, invite three synthetic addresses from **Settings › Users**,
sign in as two recipients through your local Mailpit in separate browser
contexts, and create their MCP keys. Return to the owner and turn off access
for one. The list now shows Owner, Invited, Active and Off. The same actions
are available at desktop and phone widths.

## Inspect Cards and Upload with synthetic exports

Use the local setup and synthetic owner address above. Migrate the local
schema, start `mise exec -- pnpm dev`, and sign in through Mailpit. Never use
real exports, account data or production services for inspection.

1. With no cards, open `/cards`: it shows **No cards yet**, the explanatory copy and
   **Add a card** linking to Settings. Add `Example Amex` and `Example Chase`
   with their corresponding formats in `/settings/cards`.
2. Return to `/cards`. Both cards show **Upload**, four em dashes and **Upload
   export**. Choose the Amex card's action. Its route is
   `/cards/<card id>/upload`; the Card selector navigates between the two cards.
3. Before choosing a file, check the stepper, balance label, empty drop zone,
   disabled **Load rows**, footnote and **Cancel** link to `/cards`.
4. Enter `1,820.35` and click the drop zone to choose the committed synthetic
   export `tests/fixtures/amex-platinum.csv`. Check the file name, six-row count,
   first-five-row preview, Debit/Credit signs and **Load 6 rows**. The sixth
   transaction is excluded from the preview but included when loading.
5. Drop `tests/fixtures/chase.csv` onto the Amex zone. The columns-mismatch
   state shows its zone copy and alert. Drop another file to replace it.
   For the empty-file state, create a synthetic export containing only
   `Date,Description,Amount` and drop it on the Amex zone. For the bad-row
   state, add `02/30/2026,Example merchant,12.00` as its first data row.
6. Choose the Amex Platinum fixture again, leave the balance blank, and choose
   **Load 6 rows** to see the balance error under its field. Enter `1820.35`
   and load. The app opens `/cards/<card id>/reconcile`: its balance is
   `$1,820.35`, open total is `$0.00` and difference is `$1,820.35`. The upload
   date uses America/Chicago; rows remain unticked.
7. Upload `tests/fixtures/amex-business.csv` to the same card with a different
   balance. It replaces that card's latest run without retaining history.
   On the Chase upload page, use `tests/fixtures/chase.csv` and balance `-12.50`
   to inspect the negative balance/difference and reversed issuer signs.
8. Compare `/cards` and the Upload states with Figma frames **1 Cards**, **1a Cards:
   no cards yet**, **2 Upload**, **2a Upload: no file yet**, **2b Upload: columns
   don’t match** and **2c Upload: empty file**. Cards at Reconcile offer **Continue** to Reconcile;
   Categorize offers **Continue** to Categorize, and both steps also offer
   **Reset**. Split ready and Done offer **View split**, **Upload export** and
   **Reset**; Upload offers **Upload export** alone.
9. Choose **Reset** on a card with an upload. Check that the confirmation
   names the card and explains that its uploaded transactions and progress
   will be discarded. Choose **Cancel** and check the figures stay the same.
   Open Reset again and choose **Confirm reset**. The card returns to Upload
   with four em dashes and **Upload export**. Its Settings definition, saved
   mappings and notes, categories and the other card's run remain.

Rendering tests check exact Upload copy and preview states. Server-path
integration tests cover Cards figures, session gates and the actual load action.
Visual acceptance remains sponsor judgement before merge.

## Inspect Reconcile

Use the same local synthetic sign-in and upload procedure above. Loading a
fixture opens `/cards/<card id>/reconcile`; **Continue** on the Cards home
returns there while the card is at Reconcile.

1. Check the top bar, **✓ Upload → 2. Reconcile → 3. Categorize → 4. Split**
   stepper, card heading and subtitle. The table shows dates most recent first,
   with file order within each date. Debits and credits keep the Upload formats.
2. Tick one row. Its label becomes **Open**, and **Open total** and **Difference**
   update immediately. Untick it to reverse both. Tick it again, reload, and
   confirm the saved tick and figures remain.
3. Choose the balance **Edit** toggle. Check the current value without commas
   and the **Done** toggle. Enter an unreadable value and choose Done to see
   **Enter the card balance, such as 1,820.35.** The saved balance and ticks stay
   unchanged. Try `1,820.35`, `1820.35` and `-12.50` to inspect valid saves.
4. Keep only one row ticked, then Edit the balance to that row's signed amount.
   Difference becomes `$0.00` and **Continue to categorize** becomes a link to
   `/cards/<card id>/categorize`. A nonzero difference disables it. The Cards
   home reflects the saved figures and computed step.
5. For paging, upload a synthetic Amex CSV with headers `Date,Description,Amount`
   and 23 made-up transaction rows across several dates, including two on the
   same date. Confirm **Showing 10 of 23 rows**, tick an early row, then choose
   **Load more** twice. The count becomes 20, then 23; the earlier tick stays,
   and Load more disappears when all rows are visible.
6. Compare the initial screen and balance-editing state with Figma frames
   **3 Reconcile** and **Card balance tile (editing)**. The sponsor judges visual
   acceptance before merge.

Server-path integration tests exercise the route with a real synthetic session
and a 23-row run loaded through the server operation. Mounted rendering tests
exercise the actual screen's ticks, paging, balance forms and Continue state.

## Inspect Categorize and Split

Use the local setup above, start `mise exec -- pnpm dev`, and sign in through
Mailpit with the synthetic owner address. Use only made-up data and the
loopback services. In Settings, create `Food` with categories `Dining` and
`Zero`, plus the top-level category `Allowance`, and a card `Example Amex`.
Save this synthetic CSV outside the repository:

```csv
Date,Description,Amount
11/01/2026,Example allowance,84.12
11/03/2026,Example refund,-25.45
11/02/2026,Example debit,10.00
11/02/2026,Example credit,-10.00
11/04/2026,Example excluded,999.00
```

1. Upload it to Example Amex with balance `58.67`. On Reconcile, tick every
   row except Example excluded. Difference is `$0.00`. Choose **Continue to
   categorize**, which opens `/cards/<card id>/categorize`. Cards home now
   offers **Continue** to the same page.
2. Compare the screen with Figma **4 Categorize**: the stepper, heading,
   **0 of 4 open rows categorized**, selection checkboxes, Date/Description/Amount/Category table,
   signed amounts, footnote and disabled **Continue to split**. Example excluded
   is absent. The rows are newest first, with Example debit before Example
   credit on their shared date.
3. Open **Choose a category**. Check **Search categories**, top-level Allowance
   without a heading, and the Food group. Search `fOoD` and check the matching
   paths. Assign Example allowance to Allowance and Example refund to Food › Dining.
   Tick Example debit and Example credit. Both rows are tinted, the header is
   partially checked, and the bar shows **2 rows selected**. Open **Choose a
   category** in the bar and check its search and folder groups. Compare the
   selection and open picker with Figma frames **4a Categorize: bulk edit, rows
   selected** and **4b Categorize: bulk edit, picker open**. Pick Food › Zero
   in the bar. Both rows update, the ticks clear, and the bar hides. Reload to
   confirm the saved categories. At **4 of 4**,
   **Continue to split** links to `/cards/<card id>/split`. **Back to reconcile**
   returns to Reconcile without losing categories.
4. Open Split and compare it with Figma **5 Split**: stepper, heading, pinned
   subtitle, **Current balance $58.67**, Copy all, Category/Amount table, Total,
   note and both bottom actions. The rows are **Food › Dining −$25.45**, then
   **Allowance $84.12**, and **Total $58.67**. Food › Zero and the excluded row's
   amount are absent. **Copy all** copies these two lines with literal tabs:

   ```text
   Food › Dining	-25.45
   Allowance	84.12
   ```

5. Paste into a local plain-text editor to inspect the tabs and decimal signs.
   The app sends nothing to Goodbudget and records no payment. Enter the split
   manually when appropriate. For this synthetic inspection, choose **Mark
   entered in Goodbudget**: it returns to Cards, whose step is **Done** and whose
   actions are **View split**, the secondary **Upload export** link, and
   **Reset**.
6. **View split** retains the totals, Copy all and **Back to categorize**, with
   no completion button. Go back and save a category again; Cards returns to
   **Split ready**. Mark entered again, then change a tick or balance in
   Reconcile: the run leaves Done. Unticking a row retains its category but
   removes its amount from Split after reconciling the balance.
7. Both new pages redirect to sign-in after signing out. An unreconciled run
   redirects from either page to Reconcile; a reconciled run with a missing
   category redirects from Split to Categorize. A new upload starts the next
   run; use the Cards home **Upload export** link on Split ready or Done.

Server-path integration tests reach both screens with synthetic sessions and
operation-created run state; rendering tests cover category interaction and
clipboard text. The sponsor judges the two screens against Figma before merge,
including the secondary Upload export link on Split ready and Done cards.

## Inspect remembered mappings and transaction notes

Use the local setup and synthetic sign-in above with an empty local development
budget. Create the folder `Food`, categories `Groceries` and `Dining` in it,
and an Amex card `Example Amex`. Use the current migration on the loopback
development database.

1. Open Settings > Mappings and Notes before creating either kind of rule.
   Compare their empty states and the four tabs with Figma **8b Settings:
   Mappings, none yet** and **9b Settings: Notes, none yet**.
2. Save a synthetic Amex CSV outside the repository:

   ```csv
   Date,Description,Amount
   11/13/2026,Example Shop,10.00
   11/14/2026,Example Shop,20.00
   11/15/2026,Example Snack,5.00
   ```

3. Upload the file with balance `35.00` and tick all three rows open on
   Reconcile. Continue to Categorize. Open the category picker for the first
   Example Shop transaction. Confirm **Remember for this payee** is unchecked
   by default. Check it and choose Food › Groceries. Open another picker and
   confirm Remember is unchecked again. Visit Settings > Mappings; the match
   text Example Shop appears with Food › Groceries.
4. Choose **Edit** on that mapping. Check the text and category fields, Save,
   Delete and Cancel. Change the text to blank and choose Save to see the
   error within the form. Cancel and compare the list and error state with
   Figma **8 Settings: Mappings** and **8a Settings: Mappings, editing with an
   error**.
5. In Settings > Notes choose **Add note**. Enter Example Shop, amount
   `20.00`, date November 14, 2026, and Food › Dining. Save and compare the add
   form and list with **9 Settings: Notes** and **9a Settings: Notes, adding**.
   Open Edit on the saved note and check its populated fields and Delete
   action. Cancel. Try adding a note with an invalid amount to see a save
   error within the form, then Cancel.
6. Upload the same synthetic CSV again with balance `35.00`. Reconcile starts
   with all rows unticked. Tick all three open and continue to Categorize.
   The 10.00 Example Shop row shows Food › Groceries and **From mapping**;
   the 20.00 Example Shop row shows Food › Dining and **From note**. Example
   Snack remains uncategorized. Compare the source labels and row picker with
   Figma **4 Categorize**. Tick two rows, open the bulk picker and compare
   **4a Categorize: bulk edit, rows selected** and **4b Categorize: bulk edit,
   picker open**. Verify **Remember for these payees** starts unchecked each
   time it opens.
7. Assign the uncategorized row manually with Remember off. The run is Split
   ready. Reopen Categorize and choose the same category on a source-labeled
   row. Its label disappears and stays gone after reloading. Make a bulk
   choice on the remaining source-labeled row with Remember off and check
   that its label also disappears. Settings edits or deletions of mappings and
   notes do not change loaded category assignments.
8. Inspect the Categories and Cards tabs with the new navigation and category
   deletion help text against Figma **6 Settings: Categories** and **7
   Settings: Cards**. Attempt to delete a category still used by a rule or
   latest run and check the refusal message; the category remains.

The server-path and rendering tests exercise these operations with synthetic
fixtures. The sponsor judges visual acceptance before merge.

## Governing documents

- [AGENTS.md](AGENTS.md) — agent rules and workflow profile.
- [Technical decisions](docs/technical-decisions.md) — stack, authentication,
  data protection and backups.
- [Budget model](docs/budget-model.md) — folders, categories, cards and naming rules.
- [Deployment](docs/deployment.md) — production configuration and the sponsor's
  manual migration procedure.

Never commit real account data, CSV exports, database dumps or secrets. Keep
environment files local; only `.env.example` is tracked. Financial CSV fixtures
belong under `tests/fixtures/` and must be synthetic.

## License

[MIT](LICENSE)
