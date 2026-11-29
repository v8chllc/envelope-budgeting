import { transform, type TransformResult } from "./shared";

export function chase(csv: string): TransformResult {
  return transform(csv, "Transaction Date", -1);
}
