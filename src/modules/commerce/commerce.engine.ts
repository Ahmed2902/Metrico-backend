import {
  addDateDays,
  completedWindow,
  dateWindow,
  storeDate,
} from '../intelligence/intelligence.dates.js';

export type MoneyMetrics = {
  gross: number;
  discounts: number;
  refunds: number;
  net: number;
  units: number;
  orders: number;
};
export type CommerceOrder = {
  id: string;
  date: Date;
  paid: boolean;
  /** Canonical demand eligibility (COM-02/COM-09): genuine orders count regardless of payment. Defaults to true. */
  demandEligible?: boolean;
  lines: Array<{
    productId: string | null;
    variantId: string | null;
    title: string;
    quantity: number;
    gross: number;
    discount: number;
    refunds: Array<{ date: Date; units: number; amount: number }>;
  }>;
};
export type CommerceVariant = {
  id: string;
  productId: string;
  title: string;
  productTitle: string;
  active: boolean;
  tracked: boolean;
  backorders: boolean;
  availableForSale: boolean;
  available: number | null;
  observedSince: Date | null;
  freshAt: Date | null;
  inStockDays: number;
  historyDays: number;
};
export type Finding = {
  key: string;
  category: 'SALES' | 'AVAILABILITY' | 'REFUNDS' | 'DISCOUNTS' | 'BUNDLES' | 'INVENTORY';
  severity: 'HIGH' | 'MEDIUM';
  title: string;
  summary: string;
  action: string;
  productId: string | null;
  evidence: Record<string, string | number | null>;
  limitations: string[];
};
export type ProductAnalysis = {
  id: string;
  title: string;
  current: MoneyMetrics;
  comparison: MoneyMetrics;
  change: number;
  quantityEffect: number;
  priceMixEffect: number;
};
export type VariantAnalysis = CommerceVariant & {
  sold28: number;
  daysCover: number | null;
  coverage: 'FRESH' | 'STALE' | 'UNTRACKED' | 'UNKNOWN';
  slow: boolean;
  soldShare: number | null;
};
export type PairAnalysis = {
  a: string;
  b: string;
  aTitle: string;
  bTitle: string;
  orders: number;
  baskets: number;
  confidence: number;
  lift: number;
};
export type RefundCohort = {
  productId: string;
  variantId?: string;
  title: string;
  currentUnits: number;
  currentRefunded: number;
  previousUnits: number;
  previousRefunded: number;
  currentRate: number | null;
  previousRate: number | null;
};
export type CommerceSnapshot = {
  version: 1;
  generatedAt: string;
  currency: string;
  timezone: string;
  days: number;
  window: { from: string; to: string; previousFrom: string; previousTo: string };
  readiness: {
    complete: boolean;
    reason: string | null;
    evaluatedOrders: number;
    evaluatedVariants: number;
    historyFrom: string;
    limitations: string[];
  };
  current: MoneyMetrics;
  comparison: MoneyMetrics;
  change: number;
  unpaidOrders: number;
  refundActivity: {
    currentAmount: number;
    previousAmount: number;
    currentUnits: number;
    previousUnits: number;
  };
  products: ProductAnalysis[];
  variants: VariantAnalysis[];
  pairs: PairAnalysis[];
  refundCohorts: RefundCohort[];
  basketCoverage: { orders: number; skippedLargeBaskets: number };
  findings: Finding[];
  methodology: string[];
};

const empty = (): MoneyMetrics => ({
  gross: 0,
  discounts: 0,
  refunds: 0,
  net: 0,
  units: 0,
  orders: 0,
});
const round = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export function analyzeCommerce(input: {
  now: Date;
  days: number;
  timezone: string;
  currency: string;
  orders: CommerceOrder[];
  variants: CommerceVariant[];
  complete: boolean;
  reason: string | null;
  historyFrom: string;
  limitations?: string[];
  range?: { from: string; to: string };
}): CommerceSnapshot {
  const currentWindow = input.range
    ? dateWindow(input.range.from, input.range.to, input.timezone)
    : completedWindow(input.now, input.timezone, input.days);
  const comparisonWindow = input.range
    ? dateWindow(
        addDateDays(input.range.from, -input.days),
        addDateDays(input.range.from, -1),
        input.timezone,
      )
    : completedWindow(input.now, input.timezone, input.days, input.days);
  const today = storeDate(input.now, input.timezone);
  const variantNames = new Map(input.variants.map((v) => [v.id, v.title]));
  const products = new Map<string, ProductAnalysis>();
  const units28 = new Map<string, number>();
  const cohort = new Map<string, RefundCohort>();
  const baskets: string[][] = [];
  let skippedLargeBaskets = 0;
  let unpaidOrders = 0;
  const refundActivity = { currentAmount: 0, previousAmount: 0, currentUnits: 0, previousUnits: 0 };
  const current = empty();
  const comparison = empty();
  const add = (a: MoneyMetrics, b: MoneyMetrics) => {
    a.gross += b.gross;
    a.discounts += b.discounts;
    a.refunds += b.refunds;
    a.net += b.net;
    a.units += b.units;
  };

  for (const order of input.orders) {
    const date = storeDate(order.date, input.timezone);
    if (input.range ? date > today || order.date > input.now : date >= today) continue;
    if (!order.paid) {
      if (date >= currentWindow.fromDate && date <= currentWindow.toDate) unpaidOrders++;
      // Unpaid/COD orders are still demand (INV-11); only paid-sales metrics skip them.
      if (order.demandEligible !== false && date >= addDateDays(today, -28)) {
        for (const line of order.lines)
          if (line.variantId)
            units28.set(line.variantId, (units28.get(line.variantId) ?? 0) + line.quantity);
      }
      continue;
    }
    const period =
      date >= currentWindow.fromDate && date <= currentWindow.toDate
        ? 'current'
        : date >= comparisonWindow.fromDate && date <= comparisonWindow.toDate
          ? 'comparison'
          : null;
    const orderProducts = new Set<string>();
    const basket = new Set<string>();
    for (const line of order.lines) {
      const id = line.productId ?? 'unassigned';
      let product = products.get(id);
      if (!product) {
        product = {
          id,
          title: line.productId ? line.title : 'Unassigned / deleted products',
          current: empty(),
          comparison: empty(),
          change: 0,
          quantityEffect: 0,
          priceMixEffect: 0,
        };
        products.set(id, product);
      }
      const eligibleRefunds = line.refunds.filter(
        (r) => r.date < input.now && r.date >= order.date,
      );
      for (const refund of eligibleRefunds) {
        const refundDate = storeDate(refund.date, input.timezone);
        if (input.range ? refundDate > today : refundDate >= today) continue;
        if (refundDate >= currentWindow.fromDate && refundDate <= currentWindow.toDate) {
          refundActivity.currentAmount += refund.amount;
          refundActivity.currentUnits += refund.units;
        } else if (
          refundDate >= comparisonWindow.fromDate &&
          refundDate <= comparisonWindow.toDate
        ) {
          refundActivity.previousAmount += refund.amount;
          refundActivity.previousUnits += refund.units;
        }
      }
      const refundedUnits = Math.min(
        line.quantity,
        eligibleRefunds.reduce((sum, r) => sum + r.units, 0),
      );
      const refundedMoney = eligibleRefunds.reduce((sum, r) => sum + r.amount, 0);
      if (period) {
        const metrics = {
          gross: line.gross,
          discounts: line.discount,
          refunds: refundedMoney,
          net: line.gross - line.discount - refundedMoney,
          units: Math.max(0, line.quantity - refundedUnits),
          orders: 0,
        };
        add(product[period], metrics);
        add(period === 'current' ? current : comparison, metrics);
        orderProducts.add(id);
      }
      // Gross observed demand is not erased by a later refund when estimating stock consumption.
      if (date >= addDateDays(today, -28) && line.variantId)
        units28.set(line.variantId, (units28.get(line.variantId) ?? 0) + line.quantity);
      if (date >= addDateDays(today, -90) && line.productId && line.quantity > refundedUnits)
        basket.add(line.productId);
      if (date >= addDateDays(today, -90) && date < addDateDays(today, -30)) {
        const cohortKey = line.variantId ?? id;
        const c = cohort.get(cohortKey) ?? {
          productId: id,
          title: variantNames.has(line.variantId ?? '')
            ? `${product.title} / ${variantNames.get(line.variantId!)}`
            : product.title,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          currentUnits: 0,
          currentRefunded: 0,
          previousUnits: 0,
          previousRefunded: 0,
          currentRate: null,
          previousRate: null,
        };
        const recent = date >= addDateDays(today, -60);
        const within30 = Math.min(
          line.quantity,
          line.refunds
            .filter(
              (r) =>
                r.date.getTime() >= order.date.getTime() &&
                r.date.getTime() < order.date.getTime() + 30 * 86_400_000,
            )
            .reduce((sum, r) => sum + r.units, 0),
        );
        if (recent) {
          c.currentUnits += line.quantity;
          c.currentRefunded += within30;
        } else {
          c.previousUnits += line.quantity;
          c.previousRefunded += within30;
        }
        cohort.set(cohortKey, c);
      }
    }
    if (period) {
      (period === 'current' ? current : comparison).orders++;
      for (const id of orderProducts) products.get(id)![period].orders++;
    }
    if (date >= addDateDays(today, -90) && basket.size > 0) {
      if (basket.size > 50) skippedLargeBaskets++;
      else baskets.push([...basket].sort());
    }
  }
  const tidy = (m: MoneyMetrics) => {
    m.gross = round(m.gross);
    m.discounts = round(m.discounts);
    m.refunds = round(m.refunds);
    m.net = round(m.gross - m.discounts - m.refunds);
  };
  tidy(current);
  tidy(comparison);
  for (const p of products.values()) {
    tidy(p.current);
    tidy(p.comparison);
    p.change = round(p.current.net - p.comparison.net);
    const p0 = ratio(p.comparison.net, p.comparison.units);
    const p1 = ratio(p.current.net, p.current.units);
    p.quantityEffect =
      p0 !== null && p1 !== null
        ? round(((p.current.units - p.comparison.units) * (p0 + p1)) / 2)
        : p.change;
    p.priceMixEffect = round(p.change - p.quantityEffect);
  }
  const productUnits28 = new Map<string, number>();
  for (const v of input.variants)
    productUnits28.set(
      v.productId,
      (productUnits28.get(v.productId) ?? 0) + (units28.get(v.id) ?? 0),
    );
  const variantRows: VariantAnalysis[] = input.variants.map((v) => {
    const sold28 = units28.get(v.id) ?? 0;
    const coverage = !v.tracked
      ? 'UNTRACKED'
      : v.available === null || !v.freshAt || v.freshAt > input.now
        ? 'UNKNOWN'
        : input.now.getTime() - v.freshAt.getTime() > 26 * 3_600_000
          ? 'STALE'
          : 'FRESH';
    const eligible = input.complete && coverage === 'FRESH' && v.active && !v.backorders;
    const total = productUnits28.get(v.productId) ?? 0;
    return {
      ...v,
      sold28,
      coverage,
      daysCover: eligible && sold28 >= 3 ? round(Math.max(0, v.available!) / (sold28 / 28)) : null,
      slow:
        eligible && v.available! >= 10 && v.historyDays >= 28 && v.inStockDays >= 25 && sold28 <= 2,
      soldShare: input.complete ? ratio(sold28, total) : null,
    };
  });
  const activeProducts = new Set(
    input.variants.filter((v) => v.active && v.availableForSale).map((v) => v.productId),
  );
  const counts = new Map<string, number>();
  const pairCounts = new Map<string, { a: string; b: string; count: number }>();
  for (const basket of baskets) {
    for (const id of basket) counts.set(id, (counts.get(id) ?? 0) + 1);
    for (let i = 0; i < basket.length; i++)
      for (let j = i + 1; j < basket.length; j++) {
        const a = basket[i]!;
        const b = basket[j]!;
        const key = `${a}:${b}`;
        const pair = pairCounts.get(key) ?? { a, b, count: 0 };
        pair.count++;
        pairCounts.set(key, pair);
      }
  }
  const pairs: PairAnalysis[] = [...pairCounts.values()]
    .filter(
      (p) =>
        p.count >= 10 &&
        baskets.length >= 100 &&
        activeProducts.has(p.a) &&
        activeProducts.has(p.b),
    )
    .map((p) => ({
      a: p.a,
      b: p.b,
      aTitle: products.get(p.a)?.title ?? p.a,
      bTitle: products.get(p.b)?.title ?? p.b,
      orders: p.count,
      baskets: baskets.length,
      confidence: p.count / counts.get(p.a)!,
      lift: (p.count * baskets.length) / (counts.get(p.a)! * counts.get(p.b)!),
    }))
    .filter((p) => p.lift >= 1.5)
    .sort((a, b) => b.orders - a.orders || b.lift - a.lift)
    .slice(0, 50);
  for (const c of cohort.values()) {
    c.currentRate = ratio(c.currentRefunded, c.currentUnits);
    c.previousRate = ratio(c.previousRefunded, c.previousUnits);
  }
  const findings: Finding[] = [];
  const push = (f: Finding) => {
    if (input.complete) findings.push(f);
  };
  const sortedProducts = [...products.values()]
    .filter((p) => p.current.orders + p.comparison.orders > 0)
    .sort((a, b) => b.current.net - a.current.net);
  for (const p of sortedProducts) {
    if (p.comparison.orders >= 10 && p.current.net < p.comparison.net * 0.8 && p.change < 0)
      push({
        key: `sales:${p.id}`,
        category: 'SALES',
        severity: 'HIGH',
        productId: p.id,
        title: `${p.title}: sales declined`,
        summary: `Net product sales changed by ${round(p.change)} ${input.currency} versus the previous ${input.days} completed days.`,
        action: 'Review unit sales, discounts, refunds and variant availability below.',
        evidence: {
          minimumComparisonOrders: 10,
          minimumDeclineRatio: 0.2,
          current: p.current.net,
          previous: p.comparison.net,
          quantityEffect: p.quantityEffect,
          priceMixEffect: p.priceMixEffect,
        },
        limitations: ['Explains the accounting change; does not establish its cause.'],
      });
    const rate = ratio(p.current.discounts, p.current.gross);
    const prior = ratio(p.comparison.discounts, p.comparison.gross);
    if (
      p.current.orders >= 20 &&
      p.comparison.orders >= 20 &&
      rate !== null &&
      prior !== null &&
      rate >= 0.1 &&
      rate - prior >= 0.05
    )
      push({
        key: `discount:${p.id}`,
        category: 'DISCOUNTS',
        severity: 'MEDIUM',
        productId: p.id,
        title: `${p.title}: deeper discounts`,
        summary: 'Allocated discounts are taking a larger share of gross product sales.',
        action: 'Review promotion depth and realized unit prices before repeating the offer.',
        evidence: { currentRate: rate, previousRate: prior, discounts: p.current.discounts },
        limitations: [
          'Promotion intent and profit impact are unknown without additional evidence.',
        ],
      });
  }
  for (const v of variantRows) {
    if (v.coverage !== 'FRESH' || !v.active || v.backorders) continue;
    if (v.available! <= 0 && (v.soldShare ?? 0) >= 0.15 && v.sold28 >= 3)
      push({
        key: `availability:${v.id}`,
        category: 'AVAILABILITY',
        severity: 'HIGH',
        productId: v.productId,
        title: `${v.productTitle} / ${v.title}: unavailable stock`,
        summary:
          'A previously selling variant has no available tracked stock at online-fulfilling locations.',
        action: 'Check availability in Shopify and review replenishment.',
        evidence: { available: v.available, sold28: v.sold28, salesShare: v.soldShare },
        limitations: [
          'Current availability does not establish when stock ran out or prove lost sales.',
        ],
      });
    else if (v.daysCover !== null && v.daysCover > 0 && v.daysCover < 14)
      push({
        key: `runway:${v.id}`,
        category: 'INVENTORY',
        severity: v.daysCover < 7 ? 'HIGH' : 'MEDIUM',
        productId: v.productId,
        title: `${v.productTitle} / ${v.title}: short runway`,
        summary: `Approximately ${v.daysCover} days of stock at the last 28 days' observed sales rate.`,
        action: 'Review stock coverage; supplier lead times and delivery dates are not known.',
        evidence: { daysCover: v.daysCover, available: v.available, sold28: v.sold28 },
        limitations: [
          'A scenario at observed sales rates, not a demand forecast or reorder quantity.',
          'Recent stockouts can understate demand.',
        ],
      });
    if (v.slow)
      push({
        key: `slow:${v.id}`,
        category: 'INVENTORY',
        severity: 'MEDIUM',
        productId: v.productId,
        title: `${v.productTitle} / ${v.title}: slow movement`,
        summary: `${v.sold28} units sold with ${v.available} currently available and ${v.inStockDays} observed in-stock days.`,
        action: 'Review merchandising or a clearance experiment before buying more.',
        evidence: { available: v.available, sold28: v.sold28, inStockDays: v.inStockDays },
        limitations: [
          'Seasonality and commercial intent are unknown. Stock value at cost is not inferred.',
        ],
      });
  }
  for (const c of cohort.values())
    if (
      input.historyFrom <= addDateDays(today, -90) &&
      c.currentUnits >= 30 &&
      c.previousUnits >= 30 &&
      c.currentRefunded >= 5 &&
      c.currentRate! >= 0.1 &&
      c.currentRate! - c.previousRate! >= 0.05
    )
      push({
        key: `refund:${c.variantId ?? c.productId}`,
        category: 'REFUNDS',
        severity: 'HIGH',
        productId: c.productId,
        title: `${c.title}: refund pressure`,
        summary:
          'More units were refunded within 30 days of sale than in the earlier equally aged cohort.',
        action:
          'Inspect the affected orders and refund records; confirm the reason before changing the product.',
        evidence: {
          minimumCohortUnits: 30,
          minimumRefundedUnits: 5,
          minimumRefundRate: 0.1,
          minimumRateIncrease: 0.05,
          currentRate: c.currentRate,
          previousRate: c.previousRate,
          currentUnits: c.currentUnits,
          currentRefunded: c.currentRefunded,
        },
        limitations: [
          'Refunds are not necessarily physical returns; no defect or sizing cause is inferred.',
        ],
      });
  for (const p of pairs.slice(0, 10))
    push({
      key: `pair:${p.a}:${p.b}`,
      category: 'BUNDLES',
      severity: 'MEDIUM',
      productId: p.a,
      title: `${p.aTitle} + ${p.bTitle}`,
      summary: `Bought together in ${p.orders} of ${p.baskets} qualifying orders.`,
      action: 'Consider a bundle or cross-sell experiment; verify pricing before publishing.',
      evidence: {
        minimumPairOrders: 10,
        minimumBaskets: 100,
        minimumLift: 1.5,
        pairOrders: p.orders,
        qualifyingOrders: p.baskets,
        lift: p.lift,
        directionalConfidence: p.confidence,
      },
      limitations: [
        'Observed association does not predict incremental sales. No bundle is created automatically.',
      ],
    });
  findings.sort(
    (a, b) =>
      Number(b.severity === 'HIGH') - Number(a.severity === 'HIGH') || a.key.localeCompare(b.key),
  );
  return {
    version: 1,
    generatedAt: input.now.toISOString(),
    currency: input.currency,
    timezone: input.timezone,
    days: input.days,
    window: {
      from: currentWindow.fromDate,
      to: currentWindow.toDate,
      previousFrom: comparisonWindow.fromDate,
      previousTo: comparisonWindow.toDate,
    },
    readiness: {
      complete: input.complete,
      reason: input.reason,
      evaluatedOrders: input.orders.length,
      evaluatedVariants: input.variants.length,
      historyFrom: input.historyFrom,
      limitations: input.limitations ?? [],
    },
    current,
    comparison,
    change: round(current.net - comparison.net),
    unpaidOrders,
    refundActivity,
    products: sortedProducts,
    variants: variantRows,
    pairs: input.complete ? pairs : [],
    refundCohorts:
      input.historyFrom <= addDateDays(today, -90) && input.complete ? [...cohort.values()] : [],
    basketCoverage: { orders: baskets.length, skippedLargeBaskets },
    findings,
    methodology: [
      'Paid and partially refunded Shopify orders; test and cancelled orders excluded upstream. Unpaid orders are counted separately.',
      'Product sales exclude shipping and tax. Refunds are attributed to the original sale cohort; values can change after late refunds.',
      input.range
        ? 'Sales comparisons use the selected store-local dates. Today is partial. Inventory and 28-day runway use current stock and recent demand.'
        : 'Comparisons use completed store-local days. All money is in Shopify shop currency.',
      'Refund rates compare 30-day follow-up for orders sold 30–59 versus 60–89 completed days ago.',
      'Basket analysis uses up to 90 completed days, distinct products per order, 100 qualifying orders, 10 pair orders and lift of at least 1.5.',
      'Inventory is observed Shopify stock; physical counts, supplier lead times and future demand are unknown.',
    ],
  };
}
