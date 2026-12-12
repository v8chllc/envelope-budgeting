import { expect, it } from "vitest";
import nextConfig from "./next.config";
import { bulkCategorySelection } from "./src/lib/bulk-category-selection";
import { amex } from "./src/lib/transformers/amex";
import { MAX_EXPORT_BYTES } from "./src/lib/upload-limit";

it("fits a full bulk category Server Action from a near-limit export with omitted descriptions", () => {
  const header = "Date,Amount,Description\n";
  const line = "01/01/2000,0\n";
  const csv = (header + line.repeat(Math.floor((MAX_EXPORT_BYTES - header.length + 1) / line.length))).trimEnd();
  const imported = amex(csv);
  if (imported.kind !== "rows") throw new Error("Expected the synthetic export to parse");
  const id = (position: number) => `12345678-1234-4000-8000-${position.toString(16).padStart(12, "0")}`;
  const rowIds = imported.rows.map(({ position }) => id(position));
  const selection = bulkCategorySelection(rowIds);
  const args = [id(0), selection, id(0)];
  const bodyBytes = Buffer.byteLength(JSON.stringify(args));

  expect(Buffer.byteLength(csv)).toBeLessThanOrEqual(MAX_EXPORT_BYTES);
  expect(Buffer.byteLength(csv) + line.length).toBeGreaterThan(MAX_EXPORT_BYTES);
  expect(selection.batches.length).toBeGreaterThan(1);
  expect(selection.batches.flatMap(({ rowIds }) => rowIds)).toEqual(rowIds);
  expect(bodyBytes).toBeGreaterThan(1024 * 1024);
  expect(bodyBytes).toBeLessThanOrEqual(nextConfig.experimental.serverActions.bodySizeLimit);
});
