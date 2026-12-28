import type { CompareWith } from '../../lib/store-dates.js';
import type { Line, Statement } from './money-statement.js';

/**
 * What moved net profit against the period before, in plain words. Pure. The lines are the parts of the statement, so
 * their effects add up to the change exactly: it states what moved, never a cause it cannot prove.
 */
/** A store that has no such line. */
const NONE: Line = { amount: 0, knownAmount: 0, state: 'KNOWN', coverage: null, sources: [], notes: [] };
const PARTS: Array<{ name: string; up: string; down: string; sign: 1 | -1; pick: (s: Statement) => Line }> = [
  { name: 'net sales', up: 'Net sales rose', down: 'Net sales fell', sign: 1, pick: (s) => s.revenue.netRevenue },
  { name: 'shipping paid by customers', up: 'Customers paid more for shipping, up', down: 'Customers paid less for shipping, down', sign: 1, pick: (s) => s.revenue.shippingCharged },
  { name: 'product cost', up: 'Product cost rose', down: 'Product cost fell', sign: -1, pick: (s) => s.costs.cogs },
  { name: 'shipping cost', up: 'Shipping cost rose', down: 'Shipping cost fell', sign: -1, pick: (s) => s.costs.shippingCost },
  { name: 'payment fees', up: 'Payment fees rose', down: 'Payment fees fell', sign: -1, pick: (s) => s.costs.paymentFees },
  { name: 'return losses', up: 'Return losses rose', down: 'Return losses fell', sign: -1, pick: (s) => s.costs.returnLoss },
  { name: 'other order costs', up: 'Other order costs rose', down: 'Other order costs fell', sign: -1, pick: (s) => s.costs.otherCosts },
  { name: 'ad spend', up: 'Ad spend rose', down: 'Ad spend fell', sign: -1, pick: (s) => s.adSpend },
  { name: 'VAT on ad bills', up: 'VAT on ad bills rose', down: 'VAT on ad bills fell', sign: -1, pick: (s) => s.adVat ?? NONE },
  { name: 'fixed costs', up: 'Salaries, rent and other fixed costs rose', down: 'Salaries, rent and other fixed costs fell', sign: -1, pick: (s) => s.fixedCosts },
  { name: 'one-off expenses', up: 'One-off expenses rose', down: 'One-off expenses fell', sign: -1, pick: (s) => s.oneOffExpenses },
];
/** The change first, then the parts that moved it most. */
const PARTS_SHOWN = 3;

export function profitWhy(current: Statement, previous: Statement, currency: string, compareWith: CompareWith = 'previous'): string[] {
  const now = current.netProfit.amount;
  const before = previous.netProfit.amount;
  const amount = (value: number) => `${Math.abs(Math.round(value)).toLocaleString('en-US')} ${currency}`;
  const moved = PARTS.flatMap((part) => {
    const a = part.pick(current).amount;
    const b = part.pick(previous).amount;
    return a === null || b === null || Math.round(a - b) === 0 ? [] : [{ part, by: a - b, effect: part.sign * (a - b) }];
  });
  const line = (m: (typeof moved)[number]) => `${m.by > 0 ? m.part.up : m.part.down} by ${amount(m.by)}.`;
  if (now === null || before === null) {
    // With a part missing on either side the change itself is not known. The parts that are known still say what moved.
    const missing = PARTS.filter((part) => part.pick(current).amount === null || part.pick(previous).amount === null).map((part) => part.name);
    if (missing.length === 0 || moved.length === 0) return [];
    const known = [...moved].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, PARTS_SHOWN);
    return [`Net profit cannot be compared yet, because not all of the ${missing.join(' and ')} is known. This much is known:`, ...known.map(line)];
  }
  const change = now - before;
  if (Math.round(change) === 0) return [];
  // What pushed profit the way it went comes first, then what held it back.
  const way = Math.sign(change);
  moved.sort((a, b) => way * (b.effect - a.effect));
  const behind = moved.filter((m) => m.effect * way > 0).slice(0, PARTS_SHOWN);
  const against = moved.filter((m) => m.effect * way < 0).at(-1);
  return [
    `Net profit ${change > 0 ? 'rose' : 'fell'} by ${amount(change)} against ${compareWith === 'year' ? 'the same dates last year' : 'the period before'}.`,
    ...behind.map(line),
    ...(against ? [`${line(against).slice(0, -1)}, which ${change > 0 ? 'took some of that back' : 'made up for some of it'}.`] : []),
  ];
}
