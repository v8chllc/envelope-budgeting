export function normalizeName(value: unknown): { name: string } | { error: string } {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) return { error: "Enter a name." };
  if (Array.from(name).length > 100) return { error: "Use 100 characters or fewer." };
  return { name };
}
