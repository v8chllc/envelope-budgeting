import { localTestDatabaseUrl } from "../tests/support/local-test-db";
import { clearAmbientPgSettings } from "./demo-database";

export function categorySeedTestTargets(value: string | undefined) {
  const target = new URL(localTestDatabaseUrl(value));
  if (!target.port) target.port = "5432";
  const databaseUrl = target.toString();
  clearAmbientPgSettings();
  return {
    poolConfig: { connectionString: databaseUrl },
    cliEnv: { DATABASE_URL: databaseUrl },
  };
}
