import type { NextConfig } from "next";
import { ROWS_PER_BULK_BATCH } from "./src/lib/bulk-category-selection";
import { MAX_EXPORT_BYTES } from "./src/lib/upload-limit";

// A date, comma, amount digit and newline take at least 13 bytes. Round up
// for a final record without a newline and omit the header from the bound.
const maxImportedRows = Math.ceil(MAX_EXPORT_BYTES / 13);
const maxBatches = Math.ceil(maxImportedRows / ROWS_PER_BULK_BATCH);
// React sends [cardId, { batches }, envelopeId] as JSON. Reserve 39 bytes
// per row UUID, 14 per batch object including its comma, and 94 for the
// empty-batch body with card and envelope UUIDs.
const bulkCategoryBodyBytes = maxImportedRows * 39 + maxBatches * 14 + 94;

const nextConfig = {
  agentRules: false,
  // Magic-link verification query strings contain credentials.
  logging: { incomingRequests: false },
  experimental: { serverActions: { bodySizeLimit: bulkCategoryBodyBytes } },
} satisfies NextConfig;

export default nextConfig;
