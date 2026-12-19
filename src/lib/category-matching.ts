import { caseFold } from "./case-fold";
import type { TransactionRow } from "./transformers/shared";

export type Mapping = { id: string; text: string; envelopeId: string };
export type Note = Mapping & { date: string; amountCents: number };
type Assignment = { envelopeId: string; categorySource: "mapping" | "note" };

export function normalizeMatchText(text: string): string {
  return caseFold(text).trim().replace(/\s+/g, " ");
}

export function longestMappings(description: string, mappings: Mapping[]): Mapping[] {
  const normalized = normalizeMatchText(description);
  let length = 0;
  let matches: Mapping[] = [];
  for (const mapping of mappings) {
    const text = normalizeMatchText(mapping.text);
    const size = Array.from(text).length;
    if (!size || size < length || !normalized.includes(text)) continue;
    if (size > length) {
      length = size;
      matches = [];
    }
    matches.push(mapping);
  }
  return matches;
}

export function importAssignments(rows: TransactionRow[], mappings: Mapping[], notes: Note[]): Map<number, Assignment> {
  const assignments = new Map<number, Assignment>();
  const rejected = new Set<number>();
  const consumed = new Set<string>();
  const candidates = rows.flatMap((row) => {
    const description = normalizeMatchText(row.description);
    return notes.flatMap((note) => {
      const text = normalizeMatchText(note.text);
      const distance = Math.abs(Date.parse(row.date) - Date.parse(note.date)) / 86_400_000;
      return text && description.includes(text) && row.amountCents === note.amountCents && distance <= 3
        ? [{ row, note, distance, length: Array.from(text).length }]
        : [];
    });
  });
  candidates.sort((a, b) => a.distance - b.distance || b.length - a.length ||
    a.row.position - b.row.position || a.note.id.localeCompare(b.note.id));

  // A sorted pass gives globally preferred candidates first. Inspect the
  // adjacent tied candidates for this row before consuming any note.
  for (let index = 0; index < candidates.length;) {
    const first = candidates[index];
    let end = index + 1;
    while (end < candidates.length && candidates[end].row.position === first.row.position &&
      candidates[end].distance === first.distance && candidates[end].length === first.length) end++;
    const available = candidates.slice(index, end).filter(({ note }) => !consumed.has(note.id));
    index = end;
    const position = first.row.position;
    if (!available.length || assignments.has(position) || rejected.has(position)) continue;
    const chosen = available[0].note;
    if (available.some(({ note }) => note.envelopeId !== chosen.envelopeId)) {
      rejected.add(position);
      continue;
    }
    consumed.add(chosen.id);
    assignments.set(position, { envelopeId: chosen.envelopeId, categorySource: "note" });
  }

  for (const row of rows) {
    if (assignments.has(row.position) || rejected.has(row.position)) continue;
    const matches = longestMappings(row.description, mappings);
    if (matches.length && matches.every((match) => match.envelopeId === matches[0].envelopeId)) {
      assignments.set(row.position, { envelopeId: matches[0].envelopeId, categorySource: "mapping" });
    }
  }
  return assignments;
}
