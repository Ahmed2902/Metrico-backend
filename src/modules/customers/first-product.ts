import { lineNetTotal, type LineValueInput } from '../shopify/index.js';

/**
 * The line worth most after all discounts (docs/ORDER_DISCOUNTS.md). A line that cannot be read is worth at most its own price:
 * when that could still be the largest, and it is another product, the answer is unknown. Undefined when there are no lines.
 */
export function largestLine<T extends LineValueInput & { productId: string | null }>(lines: readonly T[], currencyCode: string): T | 'UNKNOWN' | undefined {
  const valued = lines.map((line) => ({ line, net: lineNetTotal(line, currencyCode)?.toNumber() ?? null }));
  let best: { line: T; net: number } | undefined;
  for (const { line, net } of valued) if (net !== null && (!best || net > best.net)) best = { line, net };
  const mostOf = (line: T) => (line.originalTotal === null || line.originalTotal === undefined ? Infinity : Number(line.originalTotal.toString()));
  const rivals = valued.filter(({ line, net }) => net === null && (!best || mostOf(line) > best.net)).map(({ line }) => line);
  const products = new Set([...(best ? [best.line.productId] : []), ...rivals.map((line) => line.productId)]);
  return products.size > 1 ? 'UNKNOWN' : (best?.line ?? rivals[0]);
}
