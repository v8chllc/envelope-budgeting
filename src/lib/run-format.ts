export function money(cents: number): string {
  return `${cents < 0 ? "−" : ""}${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100)}`;
}

export function transactionDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

export function uploadDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit", timeZone: "America/Chicago" }).format(date);
}
