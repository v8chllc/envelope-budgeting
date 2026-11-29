export type TransactionRow = { date: string; description: string; amountCents: number; position: number };
export type TransformResult =
  | { kind: "rows"; rows: TransactionRow[] }
  | { kind: "columns_mismatch" }
  | { kind: "no_rows" }
  | { kind: "bad_row"; row: number }
  | { kind: "bad_description"; row: number };

/** Whole decimal cents; the same grammar is used for issuer amounts and balances. */
export function parseCents(value: string): number | null {
  const text = value.trim();
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.replaceAll(",", "").split(".");
  const cents = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

function calendarDate(value: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const [, month, day, year] = match;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number(year) > 0 && !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Keeps records (including quoted newlines) separate from physical text lines. */
function parseCsv(text: string): { records: string[][]; errorRow?: number } {
  const records: string[][] = [];
  let record: string[] = [], field = "", quoted = false, closed = false;
  const finishField = () => { record.push(field); field = ""; closed = false; };
  const finishRecord = () => { finishField(); records.push(record); record = []; };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; closed = true; }
      } else field += char;
    } else if (char === ",") finishField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      finishRecord();
    } else if (char === '"' && !field && !closed) quoted = true;
    else {
      if (closed || char === '"') return { records, errorRow: records.length };
      field += char;
    }
  }
  if (quoted) return { records, errorRow: records.length };
  if (field || record.length || closed) finishRecord();
  return { records };
}

export function transform(csv: string, dateHeader: string, sign: 1 | -1): TransformResult {
  const { records, errorRow } = parseCsv(csv.replace(/^\uFEFF/, ""));
  const header = records[0]?.map((name) => name.trim()) ?? [];
  const columns = [dateHeader, "Description", "Amount"].map((name) => header.indexOf(name));
  if (columns.some((index) => index < 0)) return { kind: "columns_mismatch" };
  if (errorRow !== undefined) return { kind: "bad_row", row: errorRow };
  const rows: TransactionRow[] = [];
  for (let index = 1; index < records.length; index++) {
    const record = records[index];
    if (record.every((field) => !field.trim())) continue;
    const date = calendarDate(record[columns[0]] ?? "");
    const amount = parseCents(record[columns[2]] ?? "");
    const description = (record[columns[1]] ?? "").trim();
    if (!date || amount === null) return { kind: "bad_row", row: index };
    if (description.includes("\0")) return { kind: "bad_description", row: index };
    rows.push({ date, description, amountCents: amount === 0 ? 0 : sign * amount, position: index });
  }
  return rows.length ? { kind: "rows", rows } : { kind: "no_rows" };
}

/** Preserve the full input for validation, then send a bounded decimal value. */
export function normalizeBalance(value: string): string | null {
  const cents = parseCents(value);
  if (cents === null) return null;
  const absolute = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}
