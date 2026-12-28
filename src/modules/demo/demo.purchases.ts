import type { PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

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
 * that is only planned. A second supplier delivered packaging ten days ago and its balance is two days late; its VAT is entered only with a courier. The rows are the ones the purchase service would have written for the same requests.
 */
export async function seedDemoPurchases(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; ordered: DemoPurchaseVariant; planned: DemoPurchaseVariant; scenario: 'courier' | 'no-courier' }) {
  const { storeId, today, id } = input;
  await client.supplierTerms.create({ data: { id: id('supplier-terms'), storeId, supplierKey: SUPPLIER_KEY, supplierName: SUPPLIER, depositPercent: DEPOSIT_PERCENT, balanceDue: 'ON_ARRIVAL' } });
  // Only the supplier is set, so the lead time and safety buffer of the store keep applying. A small catalogue can have one product for both.
  for (const productId of new Set([input.ordered.productId, input.planned.productId]))
    await client.inventoryPlanningOverride.create({ data: { id: id(`supplier-override:${productId}`), storeId, productId, supplierName: SUPPLIER } });

  await seedLateBill(client, input);
  await seedPaidStock(client, input);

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
