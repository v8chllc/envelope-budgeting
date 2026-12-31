# Deployment

A push to `main` deploys automatically to `https://budget.v8ch.com` through
Vercel. The sponsor merges pull requests. `vercel.json` selects the Next.js
framework. Builds do not read production settings or run migrations.

## Production configuration

Vercel provides these seven required settings. Never put their values in documentation,
Git, screenshots, logs or a pull request:

- `DATABASE_URL` — Neon direct, non-pooled PostgreSQL connection string.
- `BETTER_AUTH_URL` — canonical HTTPS application origin.
- `BETTER_AUTH_SECRET` — unique secret of at least 32 characters.
- `OWNER_EMAILS` — comma-separated owner emails; no wildcard.
- `MAIL_FROM_EMAIL` — verified sender address.
- `MAIL_DELIVERY` — Resend delivery mode.
- `RESEND_API_KEY` — Resend credentials.

Mailpit and test database settings are local-only. Production configuration
fails closed if HTTPS, the sender, secret or Resend delivery is invalid.

## Google sign-in — sponsor only

Google sign-in is optional. Both `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` must be present for the Google button and provider to
be enabled. Before merging the Google sign-in release:

1. In the [Google Cloud Console](https://console.cloud.google.com/), create or
   select a project, then configure Google Auth Platform branding and audience.
   For a Google Workspace organization, choose Internal if available and
   appropriate. Otherwise choose External and add the allowed Google account
   as a test user while the app is in Testing. Request only basic identity
   scopes: `openid`, `email` and `profile`.
2. Under Google Auth Platform → Clients, create an OAuth client of type
   **Web application**. Add this exact authorized redirect URI:
   `https://budget.v8ch.com/api/auth/callback/google`.
3. In the Vercel project's Production environment, set `GOOGLE_CLIENT_ID`
   to the client ID and `GOOGLE_CLIENT_SECRET` to the client secret. Keep the
   secret private. The canonical `BETTER_AUTH_URL` must be
   `https://budget.v8ch.com`.
4. Ensure the allowed address matches the primary Google account email and
   has already signed in with a magic link if it is an owner address. Invited
   people can create their user with Google or an email link.

No database migration is required for Google sign-in. After the sponsor merges
and the deployment is ready, open the production sign-in page signed out,
choose **Continue with Google**, and select the allowed account. Confirm that
the existing budget opens, sign out, and repeat Google sign-in. Cancel once
and confirm the generic error and usable email form. Finally, redeem a magic
link and sign out to confirm the alternate method still works.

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
5. Before merging the Users feature, add `OWNER_EMAILS` with the current owner address in Vercel, keeping `AUTH_EMAIL_ALLOWLIST` for the previous deployment.
6. Check the deployment at `https://budget.v8ch.com`, request one sign-in link
   for the allowed address and confirm sign-in and sign-out.
7. Once the new deployment is live and sign-in works, remove `AUTH_EMAIL_ALLOWLIST` from Vercel.

For the first release, sign-in requires the auth migration even when the app
has deployed successfully. A successful build alone does not establish that
the production schema is ready.
