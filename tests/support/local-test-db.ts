/** Refuse remote or development databases before opening a test connection. */
export function localTestDatabaseUrl(value: string | undefined): string {
  const invalid = () => new Error("TEST_DATABASE_URL must target the local envelope_budgeting_test database");
  if (!value) throw invalid();
  let url: URL;
  try { url = new URL(value); } catch { throw invalid(); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/envelope_budgeting_test" || url.search || url.hash) throw invalid();
  return value;
}
