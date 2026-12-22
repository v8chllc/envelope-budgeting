import { readFile } from "node:fs/promises";
import pg from "pg";
import { parseCategories, seedCategories, SeedError } from "./category-seed";

async function main() {
  const args = process.argv.slice(2);
  const [path, flag] = args;
  if (!path || path.startsWith("--") || args.length > 2 || (args.length === 2 && flag !== "--dry-run")) {
    throw new SeedError("Usage: pnpm seed:categories <path> [--dry-run]");
  }
  let csv: string;
  try { csv = await readFile(path, "utf8"); }
  catch { throw new SeedError(`Cannot read ${path}.`); }
  const rows = parseCategories(csv);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new SeedError("DATABASE_URL is required.");
  const userId = process.env.CATEGORY_SEED_USER_ID;
  if (!userId) throw new SeedError("CATEGORY_SEED_USER_ID is required.");
  const target = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname || target.pathname.length < 2) {
    throw new SeedError("DATABASE_URL must specify a host and database.");
  }
  if (!(target.searchParams.getAll("user").at(-1) || target.username)) {
    throw new SeedError("DATABASE_URL must specify a role.");
  }
  // pg reads many PG* defaults during construction. The standalone utility
  // uses only its URL, including any connection options explicitly in it.
  const ambient = Object.entries(process.env).filter(([key]) => key.startsWith("PG"));
  let client: pg.Client;
  try {
    for (const [key] of ambient) delete process.env[key];
    client = new pg.Client({ connectionString: databaseUrl });
    if (target.searchParams.getAll("sslmode").at(-1) === "verify-full" && typeof client.ssl === "object") {
      (client.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized = true;
    }
    // pg otherwise reads a password file later, during authentication.
    if (client.password === null) Object.defineProperty(client, "password", { value: async () => "", writable: true });
  } finally {
    for (const [key, value] of ambient) process.env[key] = value;
  }
  try {
    await client.connect();
    process.stdout.write(await seedCategories(client, rows, flag === "--dry-run", userId));
  } finally { await client.end(); }
}

try { await main(); }
catch (error) {
  // Database and provider errors may carry credentials or private data.
  process.stderr.write(`${error instanceof SeedError ? error.message : "Unable to seed categories."}\n`);
  process.exitCode = 1;
}
