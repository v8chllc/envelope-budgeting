export function fileTooLarge(size: number): boolean {
  return size > 512 * 1024;
}
