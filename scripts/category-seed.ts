import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { normalizeName } from "../src/lib/budget-name";
import { budgetTree, type Envelope, type Folder } from "../src/lib/budget-tree";

export class SeedError extends Error {}
export type CategoryRow = { line: number; names: string[] };

/** CSV record numbers count quoted multiline fields as one row. */
export function parseCategories(csv: string): CategoryRow[] {
  const records: string[] = [];
  let field = "", first = "", column = 0;
  let quoted = false, closed = false;
  const finishField = () => { if (column === 0) first = field; field = ""; column++; closed = false; };
  const finishRow = () => { finishField(); records.push(first); first = ""; column = 0; };
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (quoted) {
      if (char === '"') {
        if (csv[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; closed = true; }
      } else field += char;
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && csv[index + 1] === "\n") index++;
      finishRow();
    } else if (char === '"' && field === "" && !closed) quoted = true;
    else {
      if (closed || char === '"') throw new SeedError("Invalid CSV.");
      field += char;
    }
  }
  if (quoted) throw new SeedError("Invalid CSV.");
  if (field || column || closed) finishRow();
  const rows: CategoryRow[] = [];
  records.forEach((value, index) => {
    value = value.trim();
    if (!value || value === ".") return;
    const names = value.split(":").map((segment) => {
      const normalized = normalizeName(segment);
      if ("error" in normalized) {
        throw new SeedError(`Line ${index + 1}: ${segment.trim() ? "a name segment is longer than 100 characters." : "empty name segment."}`);
      }
      return normalized.name;
    });
    rows.push({ line: index + 1, names });
  });
  if (!rows.length) throw new SeedError("No categories found.");
  return rows;
}

export async function seedCategories(client: Client, rows: CategoryRow[], dryRun: boolean, userId: string): Promise<string> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    // Serialize with Settings writers, then inspect the state they committed.
    await client.query("select pg_advisory_xact_lock(169883, 2)");
    const existing = await client.query<{ present: boolean }>('select exists(select 1 from folder) or exists(select 1 from envelope) as present');
    if (existing.rows[0].present) throw new SeedError("Refusing to seed: folders or categories already exist.");
    const owner = await client.query('select id from "user" where id = $1 for key share', [userId]);
    if (!owner.rowCount) throw new SeedError("CATEGORY_SEED_USER_ID must identify an existing user.");
    const names = [...new Set(rows.flatMap((row) => row.names))];
    const folded = await client.query<{ name: string; folded: string }>("select name, budget_case_fold(name) as folded from unnest($1::text[]) as names(name)", [names]);
    const folds = new Map(folded.rows.map((row) => [row.name, row.folded]));
    const folders: Folder[] = [], envelopes: Envelope[] = [];
    const folderByKey = new Map<string, Folder>(), categoryPaths = new Set<string>();
    for (const row of rows) {
      const pathKey = JSON.stringify(row.names.map((name) => folds.get(name)!));
      // Duplicate paths take precedence over spelling conflicts on this row.
      if (categoryPaths.has(pathKey)) throw new SeedError(`Line ${row.line}: duplicate category.`);
      categoryPaths.add(pathKey);
      let parent: string | null = null;
      for (const name of row.names.slice(0, -1)) {
        const key = JSON.stringify([parent, folds.get(name)!]);
        let folder = folderByKey.get(key);
        if (folder && folder.name !== name) throw new SeedError(`Line ${row.line}: conflicts with a name that differs only in case.`);
        if (!folder) {
          folder = { id: randomUUID(), name, parentFolderId: parent };
          folderByKey.set(key, folder); folders.push(folder);
        }
        parent = folder.id;
      }
      envelopes.push({ id: randomUUID(), name: row.names.at(-1)!, folderId: parent });
    }
    // All rows have been validated before the first insert.
    if (!dryRun) {
      for (const folder of folders) await client.query('insert into folder (id, name, parent_folder_id, user_id) values ($1, $2, $3, $4)', [folder.id, folder.name, folder.parentFolderId, userId]);
      for (const envelope of envelopes) await client.query('insert into envelope (id, name, folder_id, user_id) values ($1, $2, $3, $4)', [envelope.id, envelope.name, envelope.folderId, userId]);
    }
    const lines = budgetTree(folders, envelopes).map((row) => `${"  ".repeat(row.depth)}${row.kind === "folder" ? "▾ " : ""}${row.name}`);
    lines.push(dryRun ? `Dry run: would create ${folders.length} folders and ${envelopes.length} categories.` : `Created ${folders.length} folders and ${envelopes.length} categories.`);
    await client.query("COMMIT");
    return lines.join("\n") + "\n";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
