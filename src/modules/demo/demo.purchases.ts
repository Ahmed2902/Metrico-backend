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
 * that is only planned. The rows are the ones the purchase service would have written for the same requests.
 */
export async function seedDemoPurchases(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; ordered: DemoPurchaseVariant; planned: DemoPurchaseVariant }) {
  const { storeId, today, id } = input;
  await client.supplierTerms.create({ data: { id: id('supplier-terms'), storeId, supplierKey: SUPPLIER_KEY, supplierName: SUPPLIER, depositPercent: DEPOSIT_PERCENT, balanceDue: 'ON_ARRIVAL' } });
  // Only the supplier is set, so the lead time and safety buffer of the store keep applying. A small catalogue can have one product for both.
  for (const productId of new Set([input.ordered.productId, input.planned.productId]))
    await client.inventoryPlanningOverride.create({ data: { id: id(`supplier-override:${productId}`), storeId, productId, supplierName: SUPPLIER } });

  const purchases = [
    { key: 'ordered', variant: input.ordered, status: 'ORDERED' as const, units: 20, orderDate: addDateDays(today, -9), arrival: addDateDays(today, 5) },
    { key: 'planned', variant: input.planned, status: 'PLANNED' as const, units: 12, orderDate: addDateDays(today, 6), arrival: addDateDays(today, 20) },
  ];
  for (const p of purchases) {
    const total = round(p.units * p.variant.unitCost);
    const deposit = round((total * DEPOSIT_PERCENT) / 100);
    const purchaseId = id(`purchase:${p.key}`);
    await client.stockPurchase.create({
      data: { id: purchaseId, storeId, supplierKey: SUPPLIER_KEY, supplierName: SUPPLIER, status: p.status, orderDate: p.orderDate, expectedArrivalDate: p.arrival, currencyCode: input.currencyCode },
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
