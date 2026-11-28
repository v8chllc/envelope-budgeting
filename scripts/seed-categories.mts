import { readFile } from "node:fs/promises";
import pg from "pg";
import { parseCategories, seedCategories, SeedError } from "./category-seed";

async function main() {
  const args = process.argv.slice(2);
  const [path, flag] = args;
  if (!path || path.startsWith("--") || args.length > 2 || (flag && flag !== "--dry-run")) {
    throw new SeedError("Usage: pnpm seed:categories <path> [--dry-run]");
  }
  let csv: string;
  try { csv = await readFile(path, "utf8"); }
  catch { throw new SeedError(`Cannot read ${path}.`); }
  const rows = parseCategories(csv);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new SeedError("DATABASE_URL is required.");
  const client = new pg.Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    process.stdout.write(await seedCategories(client, rows, flag === "--dry-run"));
  } finally { await client.end(); }
}

try { await main(); }
catch (error) {
  // Database and provider errors may carry credentials or private data.
  process.stderr.write(`${error instanceof SeedError ? error.message : "Unable to seed categories."}\n`);
  process.exitCode = 1;
}
