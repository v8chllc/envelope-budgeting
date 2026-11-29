import { transform, type TransformResult } from "./shared";

export function amex(csv: string): TransformResult {
  return transform(csv, "Date", 1);
}
