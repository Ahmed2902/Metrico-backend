import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays, dateWindow } from '../../lib/store-dates.js';

const SUPPLIER = 'Nile Textiles';
const SUPPLIER_KEY = 'nile textiles';
const DEPOSIT_PERCENT = 30;
const round = (n: number) => Math.round(n * 100) / 100;

export interface DemoPurchaseVariant {
  productId: string;
  variantId: string;
  title: string;
  /** What one unit costs from the supplier. */
  unitCost: number;
}

/**
 * One supplier (30% deposit, the rest on arrival) with an order on its way, whose balance is due this week, and a purchase
 * that is only planned. A second supplier delivered packaging ten days ago and its balance is two days late; its VAT is entered only with a courier.
 * Two orders of products of the shop arrived: one sets what a unit costs since then, the other waits for a price. The rows are the ones the purchase service would have written for the same requests.
 */
export async function seedDemoPurchases(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; ordered: DemoPurchaseVariant; planned: DemoPurchaseVariant; arrived: DemoPurchaseVariant; unpriced: DemoPurchaseVariant; timeZone: string; scenario: 'courier' | 'no-courier' }) {
  const { storeId, today, id } = input;
  await client.supplierTerms.create({ data: { id: id('supplier-terms'), storeId, supplierKey: SUPPLIER_KEY, supplierName: SUPPLIER, depositPercent: DEPOSIT_PERCENT, balanceDue: 'ON_ARRIVAL' } });
  // Only the supplier is set, so the lead time and safety buffer of the store keep applying. A small catalogue can have one product for both.
  for (const productId of new Set([input.ordered.productId, input.planned.productId]))
    await client.inventoryPlanningOverride.create({ data: { id: id(`supplier-override:${productId}`), storeId, productId, supplierName: SUPPLIER } });

  await seedLateBill(client, input);
  await seedPaidStock(client, input);
  await seedArrived(client, input);

  const purchases = [
    { key: 'ordered', variant: input.ordered, status: 'ORDERED' as const, notes: 'Second batch, same colours as last time. Ask for the size labels.', units: 20, orderDate: addDateDays(today, -9), arrival: addDateDays(today, 5) },
    { key: 'planned', variant: input.planned, status: 'PLANNED' as const, notes: null, units: 12, orderDate: addDateDays(today, 6), arrival: addDateDays(today, 20) },
  ];
  for (const p of purchases) {
    const total = round(p.units * p.variant.unitCost);
    const deposit = round((total * DEPOSIT_PERCENT) / 100);
    const purchaseId = id(`purchase:${p.key}`);
    await client.stockPurchase.create({
      data: { id: purchaseId, storeId, supplierKey: SUPPLIER_KEY, supplierName: SUPPLIER, status: p.status, notes: p.notes, orderDate: p.orderDate, expectedArrivalDate: p.arrival, currencyCode: input.currencyCode },
    });
    await client.stockPurchaseLine.create({ data: { id: id(`purchase-line:${p.key}`), storeId, purchaseId, variantId: p.variant.variantId, position: 0, title: p.variant.title, units: p.units, unitCost: p.variant.unitCost } });
    await client.stockPurchasePayment.createMany({
      data: [
        { id: id(`purchase-deposit:${p.key}`), storeId, purchaseId, position: 0, label: 'DEPOSIT', dueDate: p.orderDate, amount: deposit, paidDate: p.status === 'ORDERED' ? p.orderDate : null, fromTerms: true, dueRule: 'ON_ORDER', depositPercent: DEPOSIT_PERCENT },
        { id: id(`purchase-balance:${p.key}`), storeId, purchaseId, position: 1, label: 'BALANCE', dueDate: p.arrival, amount: round(total - deposit), fromTerms: true, dueRule: 'ON_ARRIVAL' },
      ],
    });
  }
}

/** Bought, paid and received in one go, from someone without terms, and not a product of the shop yet. */
async function seedPaidStock(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; planned: DemoPurchaseVariant; scenario: 'courier' | 'no-courier' }) {
  const { storeId, currencyCode, id } = input;
  const purchaseId = id('purchase:jeans');
  const day = addDateDays(input.today, -8);
  const unitCost = round(input.planned.unitCost * 0.4) || 0.01;
  const total = round(60 * unitCost);
  await client.stockPurchase.create({
    data: { id: purchaseId, storeId, supplierKey: 'cairo denim', supplierName: 'Cairo Denim', status: 'RECEIVED', orderDate: day, receivedDate: day, currencyCode, notes: '20 of each size: S, M and L. Light blue with white stripes, for the new season.', vatAmount: input.scenario === 'courier' ? round((total * 14) / 114) : null },
  });
  await client.stockPurchaseLine.create({ data: { id: id('purchase-line:jeans'), storeId, purchaseId, variantId: null, position: 0, title: 'Striped jeans', units: 60, unitCost } });
  await client.stockPurchasePayment.create({ data: { id: id('purchase-payment:jeans'), storeId, purchaseId, position: 0, label: 'OTHER', dueDate: day, amount: total, paidDate: day } });
}

async function seedLateBill(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; ordered: DemoPurchaseVariant; scenario: 'courier' | 'no-courier' }) {
  const { storeId, currencyCode, today, id } = input;
  const supplier = { supplierKey: 'delta packaging', supplierName: 'Delta Packaging' };
  await client.supplierTerms.create({ data: { id: id('supplier-terms:packaging'), storeId, ...supplier, depositPercent: 50, balanceDue: 'DAYS_AFTER_ARRIVAL', balanceDays: 8 } });
  const purchaseId = id('purchase:packaging');
  const [orderDate, receivedDate] = [addDateDays(today, -17), addDateDays(today, -10)];
  const unitCost = round(input.ordered.unitCost * 0.05) || 0.01;
  const total = round(100 * unitCost);
  const deposit = round(total / 2);
  await client.stockPurchase.create({
    data: { id: purchaseId, storeId, ...supplier, status: 'RECEIVED', orderDate, expectedArrivalDate: receivedDate, receivedDate, currencyCode, vatAmount: input.scenario === 'courier' ? round((total * 14) / 114) : null, balanceDueRule: 'DAYS_AFTER_ARRIVAL', balanceDueDays: 8 },
  });
  await client.stockPurchaseLine.create({ data: { id: id('purchase-line:packaging'), storeId, purchaseId, variantId: null, position: 0, title: 'Printed boxes', units: 100, unitCost } });
  await client.stockPurchasePayment.createMany({
    data: [
      { id: id('purchase-deposit:packaging'), storeId, purchaseId, position: 0, label: 'DEPOSIT', dueDate: orderDate, amount: deposit, paidDate: orderDate, fromTerms: true, dueRule: 'ON_ORDER', depositPercent: 50 },
      { id: id('purchase-balance:packaging'), storeId, purchaseId, position: 1, label: 'BALANCE', dueDate: addDateDays(today, -2), amount: round(total - deposit), fromTerms: true, dueRule: 'DAYS_AFTER_ARRIVAL', dueOffsetDays: 8 },
    ],
  });
}

/**
 * Stock that arrived and is a product of the shop (docs/COST_MODEL.md). The first came twelve days ago with a freight and a customs bill,
 * dearer than before, while 30 pieces of the old batch were left: a unit costs the average since that day. The second came four days ago
 * with a freight bill and no price yet, so what its product costs has not changed and the screen asks for the price.
 */
async function seedArrived(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; arrived: DemoPurchaseVariant; unpriced: DemoPurchaseVariant; timeZone: string; scenario: 'courier' | 'no-courier' }) {
  const { storeId, currencyCode, today, id } = input;
  const supplier = { supplierKey: 'giza trading', supplierName: 'Giza Trading' };
  const goods = round(DEMO_ARRIVED.units * round(input.arrived.unitCost * DEMO_ARRIVED.dearer));
  const [freightAmount, customsAmount] = [round(goods * 0.06), round(goods * 0.04)];
  const total = round(goods + freightAmount + customsAmount);
  const orders = [
    { key: 'arrived', variant: input.arrived, daysAgo: DEMO_ARRIVED.daysAgo, units: DEMO_ARRIVED.units, unitCost: round(input.arrived.unitCost * DEMO_ARRIVED.dearer), stockBefore: DEMO_ARRIVED.stockBefore, freightAmount, customsAmount, paid: total, vatAmount: input.scenario === 'courier' ? round((total * 14) / 114) : null, notes: 'Freight and customs are on two separate bills.' },
    { key: 'unpriced', variant: input.unpriced, daysAgo: 4, units: 15, unitCost: null, stockBefore: null, freightAmount: round(goods * 0.02), customsAmount: null, paid: round(goods * 0.02), vatAmount: input.scenario === 'courier' ? 0 : null, notes: 'The freight is paid. The invoice of the goods is still to come.' },
  ];
  for (const order of orders) {
    const received = addDateDays(today, -order.daysAgo);
    const purchaseId = id(`purchase:${order.key}`);
    const costsFrom = dateWindow(received, received, input.timeZone).instantFrom;
    await client.stockPurchase.create({
      data: { id: purchaseId, storeId, ...supplier, status: 'RECEIVED', orderDate: addDateDays(received, -10), expectedArrivalDate: received, receivedDate: received, currencyCode, notes: order.notes, vatAmount: order.vatAmount, freightAmount: order.freightAmount, customsAmount: order.customsAmount, costsFrom, costsRecordedAt: costsFrom },
    });
    await client.stockPurchaseLine.create({ data: { id: id(`purchase-line:${order.key}`), storeId, purchaseId, variantId: order.variant.variantId, position: 0, title: order.variant.title, units: order.units, unitCost: order.unitCost, stockBefore: order.stockBefore } });
    await client.stockPurchasePayment.create({ data: { id: id(`purchase-payment:${order.key}`), storeId, purchaseId, position: 0, label: 'OTHER', dueDate: received, amount: order.paid, paidDate: received } });
  }
}
const DEMO_ARRIVED = { daysAgo: 12, units: 40, dearer: 1.1, stockBefore: 30 };
