import { expect, it, vi } from "vitest";
import { Client } from "pg";
import { demoDatabaseUrl } from "./demo-database";

it("pins the same port for the seed, test pool and app even when PGPORT is loaded later", () => {
  vi.stubEnv("PGPORT", "12345");
  try {
    const defaultUrl = demoDatabaseUrl("postgresql://synthetic:synthetic@127.0.0.1/envelope_budgeting_test");
    const explicitUrl = demoDatabaseUrl("postgresql://synthetic:synthetic@127.0.0.1:54330/envelope_budgeting_test");
    expect(new Client({ connectionString: defaultUrl }).port).toBe(5432);
    expect(new Client({ connectionString: explicitUrl }).port).toBe(54330);
  } finally {
    vi.unstubAllEnvs();
  }
});
