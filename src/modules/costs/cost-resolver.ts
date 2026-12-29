import type { CostBasis, CostCategory, CostScopeType } from '../../generated/prisma/client.js';

/**
 * The cost resolver (AHM-179). Pure: give it an order, its lines and the cost rows that could apply, and it says every
 * cost that applies to each line and to the order, with where it came from and which version was used.
 *
 * Rules:
 *  - A cost applies to orders placed on or after its effective-from date and before its effective-until date. A change
 *    adds a new row; it never edits the old one, so an earlier order resolves exactly as it did before.
 *  - Unit COGS: what the last stock order that arrived made the unit cost (purchase-cost.ts), unless the merchant typed a
 *    product cost after that. Without a stock order the product cost: a variant override beats a product override, and
 *    either beats the Shopify cost. A missing cost is Unknown, never zero.
 *  - Custom items add on top. Items of different names are additive; items of the same name and scope cannot overlap
 *    in time (the service refuses it), so one item never counts twice.
 *  - A cost in another currency than the order is not converted here: it is Unknown with the reason, never summed.
 */

export interface CostLine {
  lineId: string;
  variantId: string | null;
  productId: string | null;
  collectionIds: string[];
  quantity: number;
  /** Line revenue after discounts, in the order currency. null when Shopify did not give it. */
  revenue: number | null;
}

export interface ShopifyCostRow {
  id: string;
  variantId: string;
  amount: number;
  currency: string;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
}

export interface OverrideRow {
  id: string;
  scopeType: 'PRODUCT' | 'VARIANT';
  scopeId: string;
  amount: number;
  currencyCode: string;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  /** When it was typed. A cost typed after a stock order arrived corrects that order. */
  createdAt?: Date;
}

/** The unit cost a received stock order started. */
export interface PurchaseCostRow {
  /** The line of the order. */
  id: string;
  variantId: string;
  amount: number;
  currency: string;
  effectiveFrom: Date;
  recordedAt: Date;
}

export interface ItemRow {
  id: string;
  itemKey: string;
  version: number;
  name: string;
  category: CostCategory;
  basis: CostBasis;
  amount: number;
  currencyCode: string | null;
  scopeType: CostScopeType;
  scopeId: string | null;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
}

export type CostSource = 'SHOPIFY' | 'MANUAL' | 'STOCK_ORDER';
export type UnknownReason = 'NO_COST' | 'CURRENCY_MISMATCH' | 'NO_REVENUE' | 'NO_VARIANT';

export interface ResolvedCogs {
  status: 'KNOWN' | 'UNKNOWN';
  unitCost: number | null;
  total: number | null;
  source: CostSource | null;
  /** The row that decided it: an override id, the Shopify cost row id, or the line of a stock order. */
  versionId: string | null;
  reason?: UnknownReason;
}

export interface ResolvedItem {
  itemId: string;
  itemKey: string;
  version: number;
  name: string;
  category: CostCategory;
  basis: CostBasis;
  status: 'KNOWN' | 'UNKNOWN';
  amount: number | null;
  source: 'MANUAL';
  reason?: UnknownReason;
}

export interface ResolvedLine {
  lineId: string;
  quantity: number;
  cogs: ResolvedCogs;
  items: ResolvedItem[];
}

export interface ResolvedOrderCosts {
  currency: string;
  lines: ResolvedLine[];
  orderItems: ResolvedItem[];
  totals: {
    /** Unit COGS of lines whose cost is known. */
    cogsBase: number;
    /** Custom items in category COGS. They add into COGS and stay visible line by line. */
    cogsCustom: number;
    cogsTotal: number;
    cogsUnknownUnits: number;
    cogsKnownUnits: number;
    /**
     * Unit COGS for the order as a whole: KNOWN with a total only when every line has a cost. Otherwise INCOMPLETE: the
     * total is null (Unknown is never zero or a partial sum) and the known part is `knownSubtotal` (REV-15).
     */
    cogs: { status: 'KNOWN' | 'INCOMPLETE'; total: number | null; knownSubtotal: number; coverage: { known: number; total: number } };
    otherByCategory: Partial<Record<CostCategory, number>>;
    unknownItems: number;
  };
}

export interface ResolveInput {
  orderDate: Date;
  currency: string;
  lines: CostLine[];
  shopifyCosts: ShopifyCostRow[];
  overrides: OverrideRow[];
  purchaseCosts?: readonly PurchaseCostRow[];
  items: ItemRow[];
}

export function activeAt(row: { effectiveFrom: Date; effectiveUntil: Date | null }, at: Date): boolean {
  return row.effectiveFrom.getTime() <= at.getTime() && (row.effectiveUntil === null || at.getTime() < row.effectiveUntil.getTime());
}

function latestActive<T extends { effectiveFrom: Date; effectiveUntil: Date | null }>(rows: T[], at: Date): T | null {
  let best: T | null = null;
  for (const row of rows) {
    if (!activeAt(row, at)) continue;
    if (!best || row.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = row;
  }
  return best;
}

function inScope(item: ItemRow, line: CostLine): boolean {
  switch (item.scopeType) {
    case 'ALL_PRODUCTS':
      return true;
    case 'VARIANT':
      return line.variantId !== null && line.variantId === item.scopeId;
    case 'PRODUCT':
      return line.productId !== null && line.productId === item.scopeId;
    case 'COLLECTION':
      return item.scopeId !== null && line.collectionIds.includes(item.scopeId);
  }
}

interface CogsInput {
  at: Date;
  currency: string;
  overrides: OverrideRow[];
  shopifyCosts: ShopifyCostRow[];
  purchaseCosts?: readonly PurchaseCostRow[] | undefined;
}

/** What one unit costs at a moment, and which row says so. */
export function resolveUnitCogs(unit: { variantId: string | null; productId: string | null }, input: CogsInput): Omit<ResolvedCogs, 'total'> {
  const unknown = (reason: UnknownReason) => ({ status: 'UNKNOWN' as const, unitCost: null, source: null, versionId: null, reason });
  const known = (unitCost: number, source: CostSource, versionId: string) => ({ status: 'KNOWN' as const, unitCost, source, versionId });

  let order: PurchaseCostRow | null = null;
  for (const row of unit.variantId === null ? [] : (input.purchaseCosts ?? [])) {
    if (row.variantId !== unit.variantId || row.effectiveFrom.getTime() > input.at.getTime()) continue;
    // The rows are oldest first, so of two orders on one day the last one entered counts.
    if (!order || row.effectiveFrom.getTime() >= order.effectiveFrom.getTime()) order = row;
  }
  const overrides = order === null ? input.overrides : input.overrides.filter((o) => o.createdAt !== undefined && o.createdAt.getTime() > order.recordedAt.getTime());
  const pickOverride = (scopeType: 'PRODUCT' | 'VARIANT', scopeId: string | null) =>
    scopeId === null
      ? null
      : latestActive(overrides.filter((o) => o.scopeType === scopeType && o.scopeId === scopeId), input.at);

  // Variant beats product, either beats Shopify. A foreign-currency row is Unknown rather than silently skipped, so a
  // wrong-currency override cannot hide behind the Shopify cost.
  const override = pickOverride('VARIANT', unit.variantId) ?? pickOverride('PRODUCT', unit.productId);
  if (override) {
    if (override.currencyCode !== input.currency) return unknown('CURRENCY_MISMATCH');
    return known(override.amount, 'MANUAL', override.id);
  }
  if (order) return order.currency === input.currency ? known(order.amount, 'STOCK_ORDER', order.id) : unknown('CURRENCY_MISMATCH');
  if (unit.variantId === null) return unknown('NO_VARIANT');
  const shopify = latestActive(input.shopifyCosts.filter((c) => c.variantId === unit.variantId), input.at);
  if (!shopify) return unknown('NO_COST');
  if (shopify.currency !== input.currency) return unknown('CURRENCY_MISMATCH');
  return known(shopify.amount, 'SHOPIFY', shopify.id);
}

function resolveCogs(line: CostLine, input: ResolveInput): ResolvedCogs {
  const { unitCost, ...unit } = resolveUnitCogs(line, { ...input, at: input.orderDate });
  return { ...unit, unitCost, total: unitCost === null ? null : unitCost * line.quantity };
}

function resolvedItem(item: ItemRow, amount: number | null, reason?: UnknownReason): ResolvedItem {
  return {
    itemId: item.id,
    itemKey: item.itemKey,
    version: item.version,
    name: item.name,
    category: item.category,
    basis: item.basis,
    status: amount === null ? 'UNKNOWN' : 'KNOWN',
    amount,
    source: 'MANUAL',
    ...(reason ? { reason } : {}),
  };
}

const isMoneyMismatch = (item: ItemRow, currency: string) => item.basis !== 'PERCENT_OF_REVENUE' && item.currencyCode !== null && item.currencyCode !== currency;

export function resolveOrderCosts(input: ResolveInput): ResolvedOrderCosts {
  const active = input.items.filter((item) => activeAt(item, input.orderDate));
  const totals: ResolvedOrderCosts['totals'] = {
    cogsBase: 0,
    cogsCustom: 0,
    cogsTotal: 0,
    cogsUnknownUnits: 0,
    cogsKnownUnits: 0,
    cogs: { status: 'KNOWN', total: 0, knownSubtotal: 0, coverage: { known: 0, total: 0 } },
    otherByCategory: {},
    unknownItems: 0,
  };
  const add = (item: ResolvedItem) => {
    if (item.amount === null) {
      totals.unknownItems += 1;
      return;
    }
    if (item.category === 'COGS') totals.cogsCustom += item.amount;
    else totals.otherByCategory[item.category] = (totals.otherByCategory[item.category] ?? 0) + item.amount;
  };

  const lines: ResolvedLine[] = input.lines.map((line) => {
    const cogs = resolveCogs(line, input);
    if (cogs.status === 'KNOWN') {
      totals.cogsBase += cogs.total ?? 0;
      totals.cogsKnownUnits += line.quantity;
    } else totals.cogsUnknownUnits += line.quantity;

    const items: ResolvedItem[] = [];
    for (const item of active) {
      if (item.basis === 'PER_ORDER' || !inScope(item, line)) continue;
      if (isMoneyMismatch(item, input.currency)) items.push(resolvedItem(item, null, 'CURRENCY_MISMATCH'));
      else if (item.basis === 'PER_UNIT') items.push(resolvedItem(item, item.amount * line.quantity));
      else if (line.revenue === null) items.push(resolvedItem(item, null, 'NO_REVENUE'));
      else items.push(resolvedItem(item, (line.revenue * item.amount) / 100));
    }
    items.forEach(add);
    return { lineId: line.lineId, quantity: line.quantity, cogs, items };
  });

  // A per-order cost applies once if the order has any line in its scope. An all-products item applies to every order.
  const orderItems: ResolvedItem[] = [];
  for (const item of active) {
    if (item.basis !== 'PER_ORDER') continue;
    if (item.scopeType !== 'ALL_PRODUCTS' && !input.lines.some((line) => inScope(item, line))) continue;
    orderItems.push(isMoneyMismatch(item, input.currency) ? resolvedItem(item, null, 'CURRENCY_MISMATCH') : resolvedItem(item, item.amount));
  }
  orderItems.forEach(add);

  const knownLines = lines.filter((l) => l.cogs.status === 'KNOWN').length;
  totals.cogs = {
    status: knownLines === lines.length ? 'KNOWN' : 'INCOMPLETE',
    total: knownLines === lines.length ? totals.cogsBase : null,
    knownSubtotal: totals.cogsBase,
    coverage: { known: knownLines, total: lines.length },
  };
  totals.cogsTotal = totals.cogsBase + totals.cogsCustom;
  return { currency: input.currency, lines, orderItems, totals };
}

/** Share of units and orders whose unit COGS is known. A store with no units has no coverage figure, not 100%. */
export function summariseCoverage(orders: ResolvedOrderCosts[]) {
  let knownUnits = 0;
  let unknownUnits = 0;
  let ordersFullyKnown = 0;
  for (const order of orders) {
    knownUnits += order.totals.cogsKnownUnits;
    unknownUnits += order.totals.cogsUnknownUnits;
    // An order that was refunded whole has no unit left, so none without a cost.
    if (order.totals.cogsUnknownUnits === 0) ordersFullyKnown += 1;
  }
  const units = knownUnits + unknownUnits;
  return {
    orders: orders.length,
    ordersFullyKnown,
    units,
    unitsKnown: knownUnits,
    unitsUnknown: unknownUnits,
    unitCoverage: units === 0 ? null : knownUnits / units,
    orderCoverage: orders.length === 0 ? null : ordersFullyKnown / orders.length,
  };
}
