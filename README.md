# Envelope Budgeting

A personal envelope-budgeting web app.

The foundation provides magic-link sign-in, a server session gate and a signed-in
placeholder home with sign-out. Budgeting screens and tables are not present.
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
`owner@example.invalid` in `AUTH_EMAIL_ALLOWLIST` for development. A missing or
blank allowlist admits nobody; `*` is invalid.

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
never contact Resend, Neon or Vercel. There are no browser end-to-end journeys.

Commit generated migrations with schema changes. Regeneration must leave
`drizzle/` unchanged. A build works without any of the seven production settings
and never migrates a database. CI runs the same install, lint, type, unit,
migration, integration and build commands on pull requests and pushes to `main`.

## Inspect the sign-in states

Run `pnpm dev` through mise and open `/sign-in` in a signed-out browser:

1. **Form:** reload `/sign-in` to see the initial form.
2. **Link sent:** enter a valid synthetic address and submit. An accepted
   request displays the link-sent message whether or not that address is in
   the allowlist. For an allowed address, open its message in Mailpit and use
   the link to reach the placeholder home; sign out to return.
3. **Send failed:** from the same browser, submit six times within 60 seconds.
   The sixth request receives HTTP 429 and displays the send-failed message.
   The field and submit button remain visible. Wait for the limit window to
   expire before further sign-in requests.

Compare these three states with the sign-in design. Rendering tests verify the
exact text; visual design acceptance is a sponsor judgement before merge.

## Governing documents

- [AGENTS.md](AGENTS.md) — agent rules and workflow profile.
- [Technical decisions](docs/technical-decisions.md) — stack, authentication,
  data protection and backups.
- [Deployment](docs/deployment.md) — production configuration and the sponsor's
  manual migration procedure.

Never commit real account data, CSV exports, database dumps or secrets. Keep
environment files local; only `.env.example` is tracked. Financial CSV fixtures
belong under `tests/fixtures/` and must be synthetic.

## License

[MIT](LICENSE)
