export function money(cents: number): string {
  const absolute = Math.abs(cents);
  const dollars = Math.floor(absolute / 100);
  return `${cents < 0 ? "−" : ""}$${new Intl.NumberFormat("en-US").format(dollars)}.${String(absolute % 100).padStart(2, "0")}`;
}

export function transactionDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

export function uploadDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "America/Chicago" }).format(date);
}
