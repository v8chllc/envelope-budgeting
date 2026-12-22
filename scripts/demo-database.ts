/** Validate the exact target before any destructive seed operation. */
export function demoDatabaseUrl(value: string | undefined): string {
  if (!value) throw new Error("DATABASE_URL is required.");
  let target: URL;
  try { target = new URL(value); }
  catch { throw new Error("DATABASE_URL must be a PostgreSQL URL."); }
  if (!["postgres:", "postgresql:"].includes(target.protocol)) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL.");
  }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) {
    throw new Error("DATABASE_URL must target a loopback host.");
  }
  if (!["/envelope_budgeting_dev", "/envelope_budgeting_test"].includes(target.pathname)) {
    throw new Error("DATABASE_URL must name envelope_budgeting_dev or envelope_budgeting_test.");
  }
  // pg connection-string query parameters can override the validated target.
  if (target.search || target.hash || !target.username || !target.password) {
    throw new Error("DATABASE_URL must supply a role and password without query parameters or fragments.");
  }
  // An explicit port keeps pg on the same local target even if a caller
  // subsequently loads PGPORT (for example, Next dev reading .env.local).
  if (!target.port) target.port = "5432";
  return target.toString();
}

export function clearAmbientPgSettings() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("PG")) delete process.env[key];
  }
}
