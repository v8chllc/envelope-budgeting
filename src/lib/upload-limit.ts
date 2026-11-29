// Next's default action body limit is 1 MiB. Reserve 1 KiB for the
// multipart fields, fixed filename, normalized balance and action framing.
export const MAX_EXPORT_BYTES = 1024 * 1024 - 1024;
export function fileTooLarge(size: number): boolean {
  return size > MAX_EXPORT_BYTES;
}
