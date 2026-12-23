# Deployment

A push to `main` deploys automatically to `https://budget.v8ch.com` through
Vercel. The sponsor merges pull requests. `vercel.json` selects the Next.js
framework. Builds do not read production settings or run migrations.

## Production configuration

Vercel provides these seven settings. Never put their values in documentation,
Git, screenshots, logs or a pull request:

- `DATABASE_URL` — Neon direct, non-pooled PostgreSQL connection string.
- `BETTER_AUTH_URL` — canonical HTTPS application origin.
- `BETTER_AUTH_SECRET` — unique secret of at least 32 characters.
- `AUTH_EMAIL_ALLOWLIST` — the allowed email address; no wildcard.
- `MAIL_FROM_EMAIL` — verified sender address.
- `MAIL_DELIVERY` — Resend delivery mode.
- `RESEND_API_KEY` — Resend credentials.

Mailpit and test database settings are local-only. Production configuration
fails closed if HTTPS, the sender, secret or Resend delivery is invalid.

## Production migrations — sponsor only

Agents never run production migrations or change provider settings.

1. Review the committed migration. Schema changes must be compatible with the
   previous deployment, since it may continue serving while the migration runs.
   A migration that locks budget tables first takes the budget writer lock
   (`pg_advisory_xact_lock(169883, 2)`), then locks tables in the order card
   and rules, then folder, then envelope.
2. Take a manual Neon snapshot before every production migration. Neon Free's
   six-hour restore window supplements this snapshot.
3. From a terminal, supply `DATABASE_URL` using Neon's direct, non-pooled
   connection string through a private environment. Never print it or place it
   in shell history. Use the repository's pinned Node and pnpm toolchain.
4. Run `pnpm db:migrate` by hand. Never run a production migration during a
   build, CI test, automatic deployment or scheduled task.
5. Check the deployment at `https://budget.v8ch.com`, request one sign-in link
   for the allowed address and confirm sign-in and sign-out.

For the first release, sign-in requires the auth migration even when the app
has deployed successfully. A successful build alone does not establish that
the production schema is ready.
