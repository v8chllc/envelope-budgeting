import { expect, it } from "vitest";
import { localTestDatabaseUrl } from "./local-test-db";
it("rejects missing, remote, development and routed database URLs before connecting", () => {
  for (const value of [undefined, "", "private marker", "postgresql://user:pass@remote.example.invalid/envelope_budgeting_test", "postgresql://localhost/envelope_budgeting_dev", "postgresql://localhost/envelope_budgeting_test?host=remote", "postgresql://localhost/envelope_budgeting_test#fragment"]) expect(() => localTestDatabaseUrl(value)).toThrow(/^TEST_DATABASE_URL must target the local envelope_budgeting_test database$/);
  expect(localTestDatabaseUrl("postgresql://local:local@127.0.0.1:54330/envelope_budgeting_test")).toContain("/envelope_budgeting_test");
});
