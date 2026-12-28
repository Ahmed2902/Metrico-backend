/** What the placed orders of one store day and one kind of customer sold. `unread…`: orders whose amount cannot be read. */
export interface OrderSalesRow {
  period: 'CURRENT' | 'COMPARISON';
  segment: 'NEW' | 'RETURNING' | 'UNKNOWN';
  day: string;
  orders: number;
  /** After discounts, without VAT and shipping, before returns. */
  sales: number;
  unreadSales: number;
  /** `sales` less what went back. */
  net: number;
  unreadNet: number;
}

export interface OrderSales {
  /** Products sold after discounts, without VAT and shipping, before returns. Null when one order cannot be read. */
  sales: number | null;
  /** The same less returns: the net sales of Money, for the orders placed. */
  netSales: number | null;
  /** What is known of `netSales` when it is null. */
  knownNetSales: number;
  /** `sales` per order. Shopify's definition: gross sales less discounts, over orders, before returns, without VAT and shipping. */
  aov: number | null;
}

const cents = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** The average order value of every kind of customer, for the orders placed in one period. */
export const orderValueOf = (rows: readonly OrderSalesRow[], period: OrderSalesRow['period'], segment?: OrderSalesRow['segment']) =>
  sumOrderSales(rows.filter((row) => row.period === period && (segment === undefined || row.segment === segment))).aov;

export function sumOrderSales(rows: readonly OrderSalesRow[]): OrderSales {
  const total = (pick: (row: OrderSalesRow) => number) => cents(rows.reduce((sum, row) => sum + pick(row), 0));
  const sales = total((r) => r.unreadSales) > 0 ? null : total((r) => r.sales);
  const orders = total((r) => r.orders);
  const knownNetSales = total((r) => r.net);
  return { sales, netSales: total((r) => r.unreadNet) > 0 ? null : knownNetSales, knownNetSales, aov: sales !== null && orders > 0 ? sales / orders : null };
}
