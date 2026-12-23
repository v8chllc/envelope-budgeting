export function money(cents: number | bigint): string {
  const value = BigInt(cents);
  const absolute = value < BigInt(0) ? -value : value;
  const dollars = absolute / BigInt(100);
  return `${value < BigInt(0) ? "−" : ""}$${new Intl.NumberFormat("en-US").format(dollars)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
}

export function transactionDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

export function uploadDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "America/Chicago" }).format(date);
}

/** A plain decimal for balance fields and Goodbudget's tab-separated split. */
export function balanceText(cents: number | bigint): string {
  const value = BigInt(cents);
  const absolute = value < BigInt(0) ? -value : value;
  return `${value < BigInt(0) ? "-" : ""}${absolute / BigInt(100)}.${String(absolute % BigInt(100)).padStart(2, "0")}`;
}
