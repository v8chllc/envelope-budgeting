# Envelope Budgeting — Agent Instructions

Read [README.md](README.md), [docs/technical-decisions.md](docs/technical-decisions.md),
[docs/deployment.md](docs/deployment.md), and [docs/budget-model.md](docs/budget-model.md)
before making changes. They govern setup, security, deployment and budgeting.
`package.json` defines the executable checks.

Use the pinned Node and pnpm versions in `mise.toml`. Keep fixtures synthetic,
using reserved domains such as `example.invalid`. Never read, log or commit
real financial exports, email addresses, sessions, magic-link tokens or secrets.
No test contacts production infrastructure. Test database connections must use
the disposable loopback `envelope_budgeting_test` database.

Every application page checks the session on the server. A client-only check is
insufficient. Keep configuration, database access, mail and authentication on
the server. Never add migrations to a build or deploy command. Enforce current
access at delivery, user creation, session creation, page and server operation
access, and MCP authentication. Owners come only from OWNER_EMAILS.

Run the quality commands below. With local services running, also migrate the
test database and run `mise exec -- pnpm test:integration` as documented in the
README when authentication, persistence or server paths change. Committed
migrations must match the schema: `mise exec -- pnpm db:generate` must leave
`drizzle/` unchanged.

## Agent workflow profile

```yaml
autonomy: autonomous
tracking: required
coordination_repository: v8chllc/project-management
branch_naming: "type/short-description"
commit_style: conventional
merge_method: rebase
required_gates:
  - CI workflow must pass on the pull request head (gh pr checks <number>)
review_capability: consensus-review
journey: "automated: mise exec -- pnpm test:e2e"
quality_commands:
  - mise exec -- pnpm lint
  - mise exec -- pnpm typecheck
  - mise exec -- pnpm test
  - mise exec -- pnpm build
release_steps: none
prohibited_actions:
  - never run a production migration
  - never contact Resend or production infrastructure from tests
  - never commit real account data, issuer or Goodbudget exports, or database dumps
  - never merge without sponsor direction
deploy_triggers:
  - a push to main reaches production at budget.v8ch.com through Vercel
data_sensitivity:
  - email addresses, sessions, magic-link tokens, secrets and real transaction data
synchronized_with: none
```
