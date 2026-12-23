import { demoDatabaseUrl, clearAmbientPgSettings } from "./demo-database";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--without-key")) {
  process.stderr.write("Usage: pnpm seed:demo [--without-key]\n");
  process.exit(1);
}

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
    await seedDemo({ withoutKey: args.includes("--without-key") });
    process.stdout.write("Created demo budget.\n");
  } finally {
    await database.$client.end();
  }
} catch {
  process.stderr.write("Unable to seed demo budget. Check local configuration and migrations.\n");
  process.exitCode = 1;
}
