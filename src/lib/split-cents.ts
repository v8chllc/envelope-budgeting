/** Allocate signed remainder cents to the first entries in an already ordered tag list. */
export function splitCents(balance: bigint, count: number): bigint[] {
  if (count === 0) return [];
  const divisor = BigInt(count);
  const share = balance / divisor;
  const remainder = balance % divisor;
  const extra = remainder < BigInt(0) ? BigInt(-1) : BigInt(1);
  const remainderCount = remainder < BigInt(0) ? -remainder : remainder;
  return Array.from({ length: count }, (_, index) =>
    share + (BigInt(index) < remainderCount ? extra : BigInt(0)));
}
