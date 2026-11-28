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

There are no run or transaction-row tables yet. Categories and cards can be
deleted; restrictions involving a card's latest run belong with those tables.
The Categories footnote describes that planned category restriction. Upload,
category imports and the searchable category picker are not implemented.

Migrations are additive and run explicitly. The sponsor takes a manual Neon
snapshot and runs the production migration after merge, following
[deployment.md](deployment.md). Builds and deployments never run migrations.
