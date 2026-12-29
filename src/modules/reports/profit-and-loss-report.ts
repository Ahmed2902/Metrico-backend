/**
 * The words of a saved monthly profit and loss (AHM-325), for its email and PDF. Pure: the stored `profitAndLoss` section goes in,
 * lines of text come out in the server's order. No amount is worked out here.
 */
import { storeDate } from '../../lib/store-dates.js';

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const records = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface ProfitAndLossRow {
  key: string;
  label: string;
  value: string;
  previous: string;
  change: string;
  total: boolean;
  /** What is missing and what else to know, one sentence each. */
  remarks: string[];
}
export interface ProfitAndLossView {
  currency: string;
  /** How the sales are counted. */
  assumed: string | null;
  /** The month was closed: the figures are as they were on that day. */
  closed: string | null;
  sections: Array<{ title: string; rows: ProfitAndLossRow[] }>;
  /** Labels of the totals that are Unknown. */
  unknownTotals: string[];
}

export const PROFIT_AND_LOSS_COLUMNS = ['This month', 'Month before', 'Change'] as const;
const SECTIONS: Record<string, string> = { SALES: 'Sales', PRODUCT: 'Products', ORDERS: 'Orders', ADS: 'Ads', EXPENSES: 'Expenses', OUTSIDE: 'Outside the profit' };
const CHANNELS: Record<string, string> = { '#meta-integration': 'Meta', '#tiktok-integration': 'TikTok', '#google-ads-integration': 'Google Ads' };

const many = (n: number | null, one: string, more: string, unknown: string) => (n === null ? unknown : `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`);
const MISSING: Record<string, (n: number | null) => string> = {
  PRODUCT_COST: (n) => `${many(n, 'sold unit has', 'sold units have', 'Some sold units have')} no product cost.`,
  SHIPPING_COST: (n) => `${many(n, 'order has', 'orders have', 'Some orders have')} no shipping cost.`,
  PAYMENT_FEE: (n) => `${many(n, 'order has', 'orders have', 'Some orders have')} no payment fee.`,
  RETURN_NOT_CHECKED: (n) => `${many(n, 'returned order has', 'returned orders have', 'Some returned orders have')} no result yet.`,
  SHIPPING_CHARGE: (n) => `Shopify gave no shipping amount for ${many(n, 'order', 'orders', 'some orders')}.`,
  OTHER_COST: (n) => `${many(n, 'order has', 'orders have', 'Some orders have')} an extra cost that cannot be worked out.`,
  REFUND_WITHOUT_PRODUCT: (n) => `${many(n, 'refund does', 'refunds do', 'Some refunds do')} not say which product it was for.`,
  LINE_NOT_READABLE: (n) => `${many(n, 'order line', 'order lines', 'Some order lines')} could not be read from Shopify.`,
  TAX_NOT_READ: (n) => `The VAT of ${many(n, 'order', 'orders', 'some orders')} is not read yet.`,
  EXCHANGE_RATE: (n) => `${many(n, 'expense is', 'expenses are', 'Some expenses are')} in another currency without an exchange rate yet.`,
  ADS_NOT_AVAILABLE: () => 'The plan needs an ad channel chosen first.',
  TOO_MANY_ORDERS: () => 'This month has more orders than Metrico can add up at once.',
};
function missingText(item: Raw): string {
  const code = String(item.code);
  const path = typeof item.fixPath === 'string' ? item.fixPath : '';
  const channel = CHANNELS[path.slice(path.indexOf('#'))];
  if (code === 'ADS_STOPPED') return `${channel ? `${channel} spend` : 'Ad spend'} has not been read for several days.`;
  if (code === 'ADS_BEFORE_FIRST_READ') return `${channel ? `${channel} spend` : 'Ad spend'} of the first days was never read by Metrico.`;
  if (code === 'ADS_OTHER_CURRENCY') return channel ? `The ${channel} ad account is in another currency, and some days have no exchange rate.` : 'An ad account is in another currency, and some days have no exchange rate.';
  return Object.hasOwn(MISSING, code) ? MISSING[code]!(num(item.count)) : 'Something this line needs is missing.';
}

/** One number of decimals for the whole statement, so the lines visibly add up. */
function formatter(lines: Raw[]) {
  const whole = lines.every((l) => [l.amount, l.knownAmount, l.previous].every((v) => num(v) === null || Number.isInteger(v)));
  const digits = whole ? 0 : 2;
  return (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/^-(?=[0.]+$)/, '');
}
const signed = (n: number, text: string) => (n > 0 ? `+${text}` : text);

/** How the sales are counted, with what was still on its way. Null when there is nothing to say. */
function revenueNote(revenue: Raw): string | null {
  if (typeof revenue.note !== 'string' || (revenue.assumed !== true && revenue.basis !== 'DELIVERED')) return null;
  const orders = isRecord(revenue.pending) ? num(revenue.pending.orders) : null;
  return orders ? `${revenue.note} ${many(orders, 'order was', 'orders were', '')} still on the way and not counted.` : revenue.note;
}

/** The day in the store's time zone. */
function localDate(iso: string, timezone: unknown): string {
  try {
    return storeDate(new Date(iso), typeof timezone === 'string' ? timezone : 'UTC');
  } catch {
    return iso.slice(0, 10);
  }
}

export function isProfitAndLossSnapshot(content: unknown): boolean {
  return isRecord(content) && isRecord(content.profitAndLoss) && Array.isArray(content.profitAndLoss.lines);
}

export function profitAndLossView(section: unknown): ProfitAndLossView {
  const statement = isRecord(section) ? section : {};
  const currency = typeof statement.currency === 'string' ? statement.currency : '';
  const lines = records(statement.lines);
  const money = formatter(lines);
  const sections: ProfitAndLossView['sections'] = [];
  const unknownTotals: string[] = [];
  for (const line of lines) {
    const title = SECTIONS[String(line.section)] ?? 'Other';
    const amount = num(line.amount);
    const known = num(line.knownAmount) ?? 0;
    const total = line.kind === 'TOTAL';
    const label = String(line.label ?? 'Line');
    if (total && amount === null) unknownTotals.push(label);
    const previous = num(line.previous);
    const change = num(line.change);
    const percent = num(line.changePercent);
    const remarks = records(line.missing).map(missingText);
    for (const note of records(line.notes)) {
      const noted = num(note.amount);
      if (note.code === 'RETURNS_NOT_CONFIRMED') remarks.push(noted === null ? 'Some return costs are not confirmed yet, so they are not counted.' : `${currency} ${money(noted)} of return costs is not confirmed yet, so it is not counted.`);
      if (note.code === 'VAT_IN_SALES') remarks.push(`Still has ${noted === null ? '' : `${note.atLeast ? 'at least ' : ''}${currency} ${money(noted)} of `}VAT in it, because your prices include VAT. Metrico takes it out by itself once it has checked the tax of your past orders.`);
      if (note.code === 'ADS_KNOWN_UP_TO' && note.date) remarks.push(`Ad spend known up to ${String(note.date)}.`);
      if (note.code === 'ADS_DISCONNECTED' && note.date) remarks.push(`This channel was disconnected. Spend after ${String(note.date)} is not counted.`);
      if (note.code === 'RETURNS_BY_SETTING') remarks.push(`${many(num(note.count), 'returned order counts', 'returned orders count', 'Some returned orders count')} as back in stock because of your setting, not because anyone checked.`);
    }
    const row: ProfitAndLossRow = {
      key: String(line.key),
      label,
      // A total never shows its known part: with a cost missing, that would be a profit that is too high.
      value: amount !== null ? money(amount) : !total && line.state === 'PARTIAL' && known > 0 ? `At least ${money(known)}` : 'Unknown',
      previous: previous !== null ? money(previous) : line.previousState === 'NONE' ? 'None' : 'Unknown',
      change: change === null ? '-' : change === 0 ? 'No change' : `${signed(change, money(change))}${percent === null ? '' : ` (${signed(percent, percent.toLocaleString('en-US', { maximumFractionDigits: 1 }))}%)`}`,
      total,
      remarks: [...new Set(remarks)],
    };
    const last = sections.at(-1);
    if (last?.title === title) last.rows.push(row);
    else sections.push({ title, rows: [row] });
  }
  const revenue = isRecord(statement.revenue) ? statement.revenue : {};
  const closing = isRecord(statement.closing) && typeof statement.closing.closedAt === 'string' ? statement.closing : null;
  const changed = records(closing?.changes).length;
  const closed = closing
    ? `This month was closed on ${localDate(String(closing.closedAt), statement.timezone)}. The figures are as they were then.${changed > 0 ? ` ${many(changed, 'line has', 'lines have', '')} changed since. Metrico shows which.` : ''}`
    : null;
  return { currency, closed, assumed: revenueNote(revenue), sections, unknownTotals };
}
