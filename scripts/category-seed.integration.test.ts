import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { categorySeedTestTargets } from "./category-seed-test-database";

const { poolConfig, cliEnv } = categorySeedTestTargets(process.env.TEST_DATABASE_URL);
const databaseUrl = cliEnv.DATABASE_URL;
const pool = new Pool(poolConfig);
const exec = promisify(execFile);
const fixture = resolve("tests/fixtures/categories.csv");
const tree = "▾ Business\n  Hosting\n▾ Home\n  ▾ Food\n    Dining\n    Groceries\n  Repairs, supplies\nTravel\n";
const temporary: string[] = [];
async function input(csv: string) {
  const directory = await mkdtemp(join(tmpdir(), "category-seed-"));
  temporary.push(directory);
  const path = join(directory, "synthetic.csv");
  await writeFile(path, csv);
  return path;
}
async function run(path?: string, dryRun = false, extraArgs: string[] = [], overrides: Record<string, string> = {}) {
  const args = ["--import", "tsx", "scripts/seed-categories.mts", ...(path ? [path] : []), ...(dryRun ? ["--dry-run"] : []), ...extraArgs];
  try {
    // Next.js declares NODE_ENV as required globally; the CLI needs only this variable.
    const env = { ...cliEnv, CATEGORY_SEED_USER_ID: "category-seed-owner", ...overrides } as unknown as NodeJS.ProcessEnv;
    const output = await exec(process.execPath, args, { env });
    return { code: 0, ...output };
  } catch (error) {
    const failure = error as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}
async function snapshot() {
  return Promise.all(["folder", "envelope"].map(async (table) => (await pool.query(`select * from ${table} order by id`)).rows));
}
beforeEach(async () => {
  await pool.query("TRUNCATE envelope, folder CASCADE");
  await pool.query('insert into "user" (id, name, email) values ($1, $2, $3) on conflict do nothing', ["category-seed-owner", "Synthetic", "category-seed@example.invalid"]);
});
afterAll(async () => {
  await pool.query("TRUNCATE envelope, folder CASCADE");
  await pool.end();
  await Promise.all(temporary.map((path) => rm(path, { recursive: true })));
});

describe.sequential("category seed command", () => {
  it("reports exact usage without application configuration", async () => {
    expect(await run()).toEqual({ code: 1, stdout: "", stderr: "Usage: pnpm seed:categories <path> [--dry-run]\n" });
  });
  it("rejects an empty option before reading or writing", async () => {
    expect(await run(fixture, false, [""])).toEqual({ code: 1, stdout: "", stderr: "Usage: pnpm seed:categories <path> [--dry-run]\n" });
  });
  it("ignores ambient PostgreSQL connection settings", async () => {
    const url = new URL(databaseUrl);
    // An explicit target must not inherit another database or host.
    expect((await run(fixture, true, [], { PGDATABASE: "wrong", PGHOST: "invalid", PGPORT: "1", PGSSLMODE: "no-verify" })).code).toBe(0);
    url.pathname = "/";
    expect(await run(fixture, true, [], { DATABASE_URL: url.toString(), PGDATABASE: "envelope_budgeting_test" })).toEqual({ code: 1, stdout: "", stderr: "DATABASE_URL must specify a host and database.\n" });
    expect(await run(fixture, true, [], { DATABASE_URL: "postgresql:///envelope_budgeting_test", PGHOST: "127.0.0.1" })).toEqual({ code: 1, stdout: "", stderr: "DATABASE_URL must specify a host and database.\n" });
  });
  it("requires an explicit database role and supports the user query parameter", async () => {
    const url = new URL(databaseUrl);
    const role = decodeURIComponent(url.username);
    url.username = "";
    expect(await run(fixture, true, [], { DATABASE_URL: url.toString(), USER: role })).toEqual({ code: 1, stdout: "", stderr: "DATABASE_URL must specify a role.\n" });
    url.searchParams.set("user", role);
    expect((await run(fixture, true, [], { DATABASE_URL: url.toString() })).code).toBe(0);
  });
  it("rejects an untrusted server for verify-full even when Node verification is disabled", async () => {
    const directory = await mkdtemp(join(tmpdir(), "category-seed-tls-"));
    temporary.push(directory);
    const key = join(directory, "key.pem");
    const cert = join(directory, "cert.pem");
    await exec("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-days", "1"]);
    const context = createSecureContext({ key: await readFile(key), cert: await readFile(cert) });
    let startup = false;
    const server = createServer((socket) => {
      socket.once("data", () => {
        socket.write("S");
        const tls = new TLSSocket(socket, { isServer: true, secureContext: context });
        tls.on("error", () => {});
        tls.on("data", () => { startup = true; tls.destroy(); });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test server address");
      const url = `postgresql://synthetic@127.0.0.1:${address.port}/envelope_budgeting_test?sslmode=verify-full`;
      expect((await run(fixture, true, [], { DATABASE_URL: url, NODE_TLS_REJECT_UNAUTHORIZED: "0" })).code).toBe(1);
      expect(startup).toBe(false);
    } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
  });
  it("does not use an ambient password file when the URL omits a password", async () => {
    const url = new URL(databaseUrl);
    const directory = await mkdtemp(join(tmpdir(), "category-seed-pass-"));
    temporary.push(directory);
    const passwordFile = join(directory, "pgpass");
    const field = (value: string) => value.replace(/([\\:])/g, "\\$1");
    const fields = [url.hostname.replace(/^\[|\]$/g, ""), url.port || "5432", decodeURIComponent(url.pathname.slice(1)), decodeURIComponent(url.username), decodeURIComponent(url.password)];
    await writeFile(passwordFile, fields.map(field).join(":") + "\n", { mode: 0o600 });
    url.password = "";
    await exec(process.execPath, ["--input-type=module", "-e", "import pg from 'pg'; const client = new pg.Client({connectionString: process.env.DATABASE_URL}); await client.connect(); await client.query('select 1'); await client.end();"], { env: { DATABASE_URL: url.toString(), PGPASSFILE: passwordFile } as unknown as NodeJS.ProcessEnv });
    expect((await run(fixture, true, [], { DATABASE_URL: url.toString(), PGPASSFILE: passwordFile })).code).toBe(1);
    expect(await snapshot()).toEqual([[], []]);
  });
  it("seeds the synthetic export with shared folders, exact parents and Settings output order", async () => {
    expect(await run(fixture)).toEqual({ code: 0, stdout: tree + "Created 3 folders and 5 categories.\n", stderr: "" });
    const folders = (await pool.query("select name, parent_folder_id from folder order by name")).rows;
    const home = (await pool.query("select id from folder where name = 'Home'")).rows[0].id;
    const food = (await pool.query("select id from folder where name = 'Food'")).rows[0].id;
    const business = (await pool.query("select id from folder where name = 'Business'")).rows[0].id;
    expect(folders).toEqual([{ name: "Business", parent_folder_id: null }, { name: "Food", parent_folder_id: home }, { name: "Home", parent_folder_id: null }]);
    expect((await pool.query("select name, folder_id from envelope order by name")).rows).toEqual([
      { name: "Dining", folder_id: food }, { name: "Groceries", folder_id: food },
      { name: "Hosting", folder_id: business }, { name: "Repairs, supplies", folder_id: home }, { name: "Travel", folder_id: null },
    ]);
  });
  it.each([
    [null, "Cannot read <path>."],
    ["Okay\nHome::Food", "Line 2: empty name segment."],
    ["Okay\n" + "x".repeat(101), "Line 2: a name segment is longer than 100 characters."],
    ["Home:Food\nhome:food", "Line 2: duplicate category."],
    ["Home:A\nhome:B", "Line 2: conflicts with a name that differs only in case."],
    [".\n \n", "No categories found."],
  ])("rejects invalid input with exact stderr and no writes: %j", async (csv, message) => {
    const path = csv === null ? resolve("tests/fixtures/nonexistent.csv") : await input(csv);
    expect(await run(path)).toEqual({ code: 1, stdout: "", stderr: (csv === null ? message.replace("<path>", path) : message) + "\n" });
    expect(await snapshot()).toEqual([[], []]);
  });
  it.each(["folder", "envelope"])("refuses existing %s rows and preserves both tables", async (table) => {
    await pool.query(`insert into ${table} (id, name, user_id) values ('existing', 'Synthetic', 'category-seed-owner')`);
    const before = await snapshot();
    expect(await run(fixture)).toEqual({ code: 1, stdout: "", stderr: "Refusing to seed: folders or categories already exist.\n" });
    expect(await snapshot()).toEqual(before);
  });
  it("previews the same tree without writing", async () => {
    expect(await run(fixture, true)).toEqual({ code: 0, stdout: tree + "Dry run: would create 3 folders and 5 categories.\n", stderr: "" });
    expect(await snapshot()).toEqual([[], []]);
  });
  it("checks for existing folders during dry-run", async () => {
    await pool.query("insert into folder (id, name, user_id) values ('existing', 'Synthetic', 'category-seed-owner')");
    const before = await snapshot();
    expect(await run(fixture, true)).toEqual({ code: 1, stdout: "", stderr: "Refusing to seed: folders or categories already exist.\n" });
    expect(await snapshot()).toEqual(before);
  });
  it("serializes concurrent seeds so only one can write", async () => {
    const outputs = await Promise.all([run(fixture), run(fixture)]);
    expect(outputs.sort((a, b) => a.code - b.code)).toEqual([
      { code: 0, stdout: tree + "Created 3 folders and 5 categories.\n", stderr: "" },
      { code: 1, stdout: "", stderr: "Refusing to seed: folders or categories already exist.\n" },
    ]);
    const [folders, envelopes] = await snapshot();
    expect(folders).toHaveLength(3); expect(envelopes).toHaveLength(5);
  });
  it("keeps folder and category sibling-name sets separate", async () => {
    expect((await run(await input("Shared\nShared:Child"))).code).toBe(0);
    expect((await pool.query("select name from folder")).rows).toEqual([{ name: "Shared" }]);
    expect((await pool.query("select name from envelope order by name")).rows).toEqual([{ name: "Child" }, { name: "Shared" }]);
  });
  it.each([["Σ", "ς"], ["Ꟑ", "ꟑ"], ["𐕰", "𐖗"]])("uses database case folding for %s/%s conflicts and duplicate precedence", async (upper, lower) => {
    const conflict = await input(`${upper}:A\n${lower}:B`);
    expect(await run(conflict)).toEqual({ code: 1, stdout: "", stderr: "Line 2: conflicts with a name that differs only in case.\n" });
    expect(await snapshot()).toEqual([[], []]);
    expect(await run(await input(`${upper}:A\n${lower}:a`))).toEqual({ code: 1, stdout: "", stderr: "Line 2: duplicate category.\n" });
  });
});

it("writes folders and categories for the explicit seed owner", async () => {
  expect((await run(fixture)).code).toBe(0);
  for (const table of ["folder", "envelope"]) {
    expect((await pool.query(`select distinct user_id from ${table}`)).rows).toEqual([{ user_id: "category-seed-owner" }]);
  }
});
