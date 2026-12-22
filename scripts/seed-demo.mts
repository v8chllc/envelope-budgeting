import { demoDatabaseUrl, clearAmbientPgSettings } from "./demo-database";

try {
  process.env.DATABASE_URL = demoDatabaseUrl(process.env.DATABASE_URL);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}

clearAmbientPgSettings();
try {
  const { getDatabase } = await import("../src/server/database");
  const { seedDemo } = await import("./demo-seed");
  const database = getDatabase();
  try {
    await seedDemo();
    process.stdout.write("Created demo budget.\n");
  } finally {
    await database.$client.end();
  }
} catch {
  process.stderr.write("Unable to seed demo budget. Check local configuration and migrations.\n");
  process.exitCode = 1;
}
