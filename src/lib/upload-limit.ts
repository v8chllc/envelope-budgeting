// Keep the original Upload file allowance, independent of the action body
// limit for bulk category saves.
export const MAX_EXPORT_BYTES = 1024 * 1024 - 1024;
export function fileTooLarge(size: number): boolean {
  return size > MAX_EXPORT_BYTES;
}
