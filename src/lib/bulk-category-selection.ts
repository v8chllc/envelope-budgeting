// React budgets nested arrays together. Keep each UUID list within its
// own object and small enough to stay under the decoder's array budget.
export const ROWS_PER_BULK_BATCH = 20_000;

export type BulkCategorySelection = { batches: { rowIds: string[] }[] };

export function bulkCategorySelection(rowIds: string[]): BulkCategorySelection {
  const batches: BulkCategorySelection["batches"] = [];
  for (let start = 0; start < rowIds.length; start += ROWS_PER_BULK_BATCH) {
    batches.push({ rowIds: rowIds.slice(start, start + ROWS_PER_BULK_BATCH) });
  }
  return { batches };
}
