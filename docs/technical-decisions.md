# Technical decisions

## Stack and hosting

The application uses Next.js App Router, TypeScript, Tailwind 4 with an indigo
accent, PostgreSQL, Drizzle and Better Auth. Exact toolchain and dependency
versions are committed in `mise.toml`, `package.json` and `pnpm-lock.yaml` so
local and CI checks use the same stack. Vercel hosts `budget.v8ch.com`; Neon
Free provides PostgreSQL and Resend delivers production mail. Local development
uses Docker Compose PostgreSQL 17 and Mailpit, with published ports on loopback.
These services support the application on free production plans without a
separate authentication provider.

## Configuration and sign-in

Configuration is validated when a server operation first needs it. Builds do
not require production settings or open database connections. Invalid settings
produce a fixed error message without supplied values.

The comma-separated `OWNER_EMAILS` setting is normalized to exact addresses.
Missing, empty or whitespace-only admits nobody; wildcards and malformed entries
are invalid. Configured owners and enabled invitations can sign in. One shared
policy checks delivery, user creation, session creation, page and server access
and MCP authentication. Each invitation grant has a generation that changes
when access changes; links and sessions from old generations cannot be reused.
Accounts retain the timestamp of their latest sign-in. Owners alone can
manage access through Settings. Invitation delivery sends the sign-in page
URL after persisting the grant. Cancelling an invitation or disabling an
account revokes its outstanding verification links; disabling also removes
sessions. Budget records and MCP keys are retained.
Requests for disallowed addresses return the same accepted response as allowed
addresses, preventing account enumeration.

Production requires an HTTPS application URL, Resend delivery and a nonempty
Resend key. Local and test modes require a loopback HTTP URL and loopback
Mailpit SMTP host and port. The auth secret must be at least 32 characters and
must not start with `replace-`; the published default is rejected too. Runtime
configuration reads only the documented setting names. `TEST_DATABASE_URL` is
read only by tests and must name the disposable loopback test database before
any connection or cleanup occurs.

Magic links expire in five minutes, are stored using a SHA-256 token hash, and
can be redeemed once. Sessions expire after seven days. Requests are limited
to five per client IP per 60 seconds using database storage, so the limit is
shared across instances. The real Better Auth handler implements these rules;
integration tests exercise it against PostgreSQL with captured delivery.

Google sign-in is optional and available only with both Google client
credentials. Better Auth uses the authorization-code flow to request the
account chooser and the identity-only `openid`, `email`, and `profile`
scopes, without including previously granted scopes. Invited people can sign in the first time
with Google or an email link. Google creates a user only for a verified
email with an active non-owner invitation, and links to an existing user
only by the same verified email. Owners create their accounts by email link.
Returning Google sign-ins validate the provider email against the existing
user and the shared access policy. Google
sessions carry the current grant generation and are subject to the same
locked access recheck as magic-link sessions.
Google access, refresh and ID tokens and their expiry timestamps are cleared
by account-write hooks, and provider token cookies are disabled. Explicit
account linking, unlinking and provider token-management routes are disabled.
Google and magic-link callback failures use the sign-in page's generic error
message; provider details never appear in that message.

A link becomes usable only after delivery succeeds; a delivery failure attempts to delete the pending verification before returning an error. Logs use only
fixed failure fields and never include an address, URL, token, provider error or
secret. Better Auth's general logger and Next's development request logging are
disabled to prevent sensitive query strings from reaching logs.

Every page takes its access decision on the server from one shared function,
`getPageAccess` in `src/server/page-access.ts`, before reading page data.
Without an allowed session, pages redirect to `/sign-in`. A signed-in user
without an MCP key is redirected to `/onboarding`; with a key, `/sign-in` and
`/onboarding` go to `/`. The MCP key is stored only as a SHA-256 hash and is a
bearer credential for `/api/mcp` only; it grants no page access. Settings and
run operations also validate
the session and current access before reading or changing budgeting data. Sign-out deletes the session through Better Auth, clears its
cookie and returns to `/sign-in`. Server checks protect the data boundary;
client state controls the presentation of sign-in and Settings forms.

The authentication tables are `user`, `session`, `account`, `verification`
and `rate_limit`, with access grants in `user_access`. They use adapter-compatible schema shapes and UTC-aware
timestamps. Budgeting and ledger tables are governed by [budget-model.md](budget-model.md). Committed Drizzle migrations are run
explicitly, never as part of an application build.

## Financial data protection

Provider encryption protects data at rest; no additional application-level
encryption layer is used. Uploaded files are parsed in memory and never stored.
Transformers retain only date, description and amount, never card or account
numbers. Server-side Upload re-parses the original file before atomically
replacing the card's latest run. Run rows retain only converted transaction
fields and workflow references, as defined in the budget model.

No real account data, issuer or Goodbudget export, transaction data, database
dump or secret belongs in Git, fixtures, logs or screenshots. CSV files are
ignored except synthetic fixtures under `tests/fixtures/`. `.env*` is ignored
except the placeholder-only `.env.example`; database dumps and compressed SQL
backups are ignored. Examples use made-up addresses on reserved domains.

## Backups and migration safety

Neon Free provides a six-hour restore window. Before each production migration,
the sponsor takes a manual Neon snapshot. A migration runs by hand from a
terminal using the direct connection string and must remain compatible with
the previous deployment. This preserves recovery while automatic deploys and
schema changes occur separately. See [deployment.md](deployment.md).
