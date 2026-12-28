import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { addDateDays } from '../../lib/store-dates.js';

const round = (n: number) => Math.round(n * 100) / 100;
/** Per product of the catalog. The fourth is something without VAT, as books or basic food are in many countries. */
const VAT_BY_PRODUCT = [{ title: 'VAT', rate: 14 }, { title: 'VAT', rate: 14 }, { title: 'Reduced VAT', rate: 5 }, null];
const vatOf = (productIndex: number) => VAT_BY_PRODUCT[productIndex % VAT_BY_PRODUCT.length] ?? null;
/** VAT in what the demo's products cost to buy. */
export const DEMO_COST_VAT = 14;
/** A unit cost as the merchant typed it: with its VAT inside where the store gets VAT back, before the VAT where it does not. What it costs the business is `cost` in both. */
export const demoEnteredCost = (cost: number, scenario: 'courier' | 'no-courier') => (scenario === 'courier' ? cost * (1 + DEMO_COST_VAT / 100) : cost / (1 + DEMO_COST_VAT / 100));
/** The part of a price that is not VAT. */
export const demoShareWithoutVat = (productIndex: number) => 100 / (100 + (vatOf(productIndex)?.rate ?? 0));

/**
 * VAT inside the prices of the demo orders (AHM-330, docs/VAT.md). Prices do not change. Orders of more than 45 days ago were read
 * before Metrico stored the rate, so their VAT is known in total only. Without a courier a few older orders have no tax read at all.
 */
export function addDemoVat(orders: Prisma.OrderCreateManyInput[], lines: Prisma.OrderLineItemCreateManyInput[], input: { scenario: 'courier' | 'no-courier'; productIndexOf: ReadonlyMap<string, number>; now: Date }) {
  const lineOf = new Map(lines.map((line) => [line.orderId, line]));
  const age = (order: Prisma.OrderCreateManyInput) => (input.now.getTime() - new Date(order.shopifyCreatedAt as Date).getTime()) / 86_400_000;
  let old = 0;
  for (const order of orders) {
    const line = lineOf.get(order.id!)!;
    const days = age(order);
    if (input.scenario === 'no-courier' && days > 35 && old++ % 25 === 0) continue;
    const vat = vatOf(input.productIndexOf.get(line.productId!) ?? 0);
    // Shipping carries the rate of what it brings.
    const inside = (price: unknown) => (vat === null ? 0 : round((Number(price) * vat.rate) / (100 + vat.rate)));
    const amount = inside(order.currentSubtotalAmount);
    const shippingVat = inside(order.currentShippingAmount);
    order.taxesIncluded = true;
    order.currentTotalTaxAmount = round(amount + shippingVat);
    order.currentShippingTaxAmount = shippingVat;
    line.taxLines = vat === null ? [] : [{ ...(days > 45 ? {} : { title: vat.title, ratePercentage: vat.rate }), channelLiable: false, priceSet: { shopMoney: { amount: amount.toFixed(2), currencyCode: order.currencyCode } } }];
  }
}

/** What the merchant said and added by hand: Meta, TikTok and Google put 14% VAT on their bills, the VAT on an invoice for the shop's software this month, and on customs a month earlier. */
export async function seedDemoVatInvoices(client: PrismaClient, input: { storeId: string; currencyCode: string; today: string; id: (key: string) => string; averagePrice: number }) {
  const { storeId, currencyCode, today, id, averagePrice } = input;
  await client.storeFeatureFlag.create({ data: { storeId, key: 'vat-report', enabled: true } });
  await client.adBillVat.createMany({ data: (['META', 'TIKTOK', 'GOOGLE_ADS'] as const).map((provider) => ({ storeId, provider, percent: 14 })) });
  await client.vatInvoice.createMany({
    data: [
      { id: id('vat-invoice:software'), storeId, date: today, name: 'Shop software invoice', vatAmount: round(averagePrice * 0.1), currencyCode },
      { id: id('vat-invoice:customs'), storeId, date: addDateDays(today, -36), name: 'Customs on fabric', vatAmount: round(averagePrice * 0.7), currencyCode },
    ],
  });
}
