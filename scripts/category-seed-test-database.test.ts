import { Client } from "pg";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { categorySeedTestTargets } from "./category-seed-test-database";

beforeEach(() => {
  // The preparation clears PG* variables, so preserve existing values for other tests.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("PG")) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("PGPORT", "12345");
  vi.stubEnv("PGHOST", "invalid");
  vi.stubEnv("PGDATABASE", "wrong");
});

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["", 5432],
  [":54330", 54330],
])("pins both category seed targets with URL port %s", (port, expectedPort) => {
  vi.stubEnv("TEST_DATABASE_URL", `postgresql://synthetic:synthetic@127.0.0.1${port}/envelope_budgeting_test`);
  const targets = categorySeedTestTargets(process.env.TEST_DATABASE_URL);
  expect(Object.keys(process.env).filter((key) => key.startsWith("PG"))).toEqual([]);

  // Even if PGPORT is reintroduced before pg constructs a client, both targets stay pinned.
  vi.stubEnv("PGPORT", "12345");
  const poolTarget = new Client(targets.poolConfig);
  const cliTarget = new Client({ connectionString: targets.cliEnv.DATABASE_URL });
  for (const client of [poolTarget, cliTarget]) {
    expect({ host: client.host, port: client.port, database: client.database }).toEqual({
      host: "127.0.0.1",
      port: expectedPort,
      database: "envelope_budgeting_test",
    });
  }
});
