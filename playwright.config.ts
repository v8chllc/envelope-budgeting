import { defineConfig, devices } from "@playwright/test";
import { clearAmbientPgSettings, demoDatabaseUrl } from "./scripts/demo-database";
import { localTestDatabaseUrl } from "./tests/support/local-test-db";
import { browserOrigin, browserPort, syntheticServerEnv } from "./tests/support/browser-env";

const databaseUrl = demoDatabaseUrl(localTestDatabaseUrl(process.env.TEST_DATABASE_URL));
clearAmbientPgSettings();

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 1,
  timeout: 60_000,
  reporter: "list",
  use: { baseURL: browserOrigin },
  projects: [
    { name: "sign-in", testMatch: "sign-in.setup.ts", use: { ...devices["Desktop Chrome"] } },
    {
      name: "chromium",
      testMatch: "*.e2e.ts",
      dependencies: ["sign-in"],
      use: { ...devices["Desktop Chrome"], storageState: "playwright/.auth/user.json" },
    },
  ],
  webServer: {
    command: `pnpm seed:demo && pnpm dev --hostname 127.0.0.1 --port ${browserPort}`,
    url: browserOrigin,
    reuseExistingServer: false,
    timeout: 120_000,
    env: syntheticServerEnv(databaseUrl),
  },
});
