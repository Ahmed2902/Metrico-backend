import type { Line, ValueState } from './money-statement.js';

/**
 * Where the money of a period stands, stage by stage, from real sources only (Ahmed, 2026-12-12). Pure.
 *
 *  1. Shopify sales: net revenue from Shopify orders (the statement's net revenue line).
 *  2. After costs: net profit, after product cost, shipping, fees, ad spend and every other cost (the statement).
 *  3. Bosta: the cash on delivery Bosta collected on parcels delivered in the period, minus the fees Bosta charged on
 *     parcels it closed in the period (delivered or returned). What Bosta says it holds for the merchant.
 *  4. Payment gateways: card payments the gateways (Paymob, Kashier) report as paid in the period and matched to a
 *     Shopify order, minus refunds and their fees.
 *
 * No stage is assumed or delayed: each uses the day its source reports. A source that is not connected is
 * NOT_CONNECTED, never zero. A missing amount or fee makes the stage PARTIAL and is counted, never turned into 0.
 * "Received" adds the Bosta and gateway stages that are connected.
 */

export type FlowState = ValueState | 'NOT_CONNECTED';

export interface CourierCashRow {
  /** Closed in the period: delivered (cash collected) or returned (fees only). */
  status: 'DELIVERED' | 'RETURNED';
  codAmount: number | null;
  shippingFee: number | null;
  codFee: number | null;
  /** The shipment's currency, or null when the courier did not say. */
  currencyCode: string | null;
  /** When the courier closed it. */
  at?: Date | null;
}

export interface GatewayCashRow {
  /** PAID adds the payment. REFUNDED takes the refunded amount back off. Nothing else is read. */
  status?: 'PAID' | 'REFUNDED';
  amount: number | null;
  fee: number | null;
  currencyCode: string | null;
}

export interface FlowStage {
  id: 'SHOPIFY_SALES' | 'AFTER_COSTS' | 'COURIER_CASH' | 'GATEWAY_CASH';
  label: string;
  amount: number | null;
  /** The part that is known, when the stage is PARTIAL. */
  knownAmount: number;
  state: FlowState;
  source: 'SHOPIFY' | 'METRICO' | 'BOSTA' | 'PAYMENT_GATEWAYS';
  notes: string[];
}

export interface MoneyFlow {
  stages: FlowStage[];
  received: { amount: number | null; knownAmount: number; state: FlowState };
  courier: {
    connected: boolean;
    codCollected: number;
    fees: number;
    net: number;
    delivered: number;
    returned: number;
    withoutAmount: number;
    otherCurrency: number;
  } | null;
  gateways: {
    connected: boolean;
    paid: number;
    refunded: number;
    fees: number;
    net: number;
    transactions: number;
    withoutFee: number;
    otherCurrency: number;
  } | null;
}

const round = (n: number) => Math.round(n * 100) / 100;

function fromLine(
  id: FlowStage['id'],
  label: string,
  source: FlowStage['source'],
  line: Line,
): FlowStage {
  return {
    id,
    label,
    amount: line.amount,
    knownAmount: line.knownAmount,
    state: line.state,
    source,
    notes: [],
  };
}

export function courierCash(rows: CourierCashRow[], currency: string) {
  let codCollected = 0;
  let fees = 0;
  let delivered = 0;
  let returned = 0;
  let withoutAmount = 0;
  let otherCurrency = 0;
  for (const row of rows) {
    if (row.currencyCode !== null && row.currencyCode !== currency) {
      otherCurrency += 1;
      continue;
    }
    if (row.status === 'DELIVERED') delivered += 1;
    else returned += 1;
    const missingCod = row.status === 'DELIVERED' && row.codAmount === null;
    const missingFees = row.shippingFee === null && row.codFee === null;
    if (missingCod || missingFees) withoutAmount += 1;
    if (row.status === 'DELIVERED') codCollected += row.codAmount ?? 0;
    fees += (row.shippingFee ?? 0) + (row.codFee ?? 0);
  }
  return {
    codCollected: round(codCollected),
    fees: round(fees),
    net: round(codCollected - fees),
    delivered,
    returned,
    withoutAmount,
    otherCurrency,
  };
}

/** One store day of what the courier closed, with how many parcels have no amount to add. */
export interface CourierCashDay {
  codCollected: number;
  codMissing: number;
  fees: number;
  feesMissing: number;
  delivered: number;
  returned: number;
}

/** `courierCash` by the store day the courier closed each parcel. A day with no closed parcel is absent. */
export function courierCashByDay(rows: CourierCashRow[], currency: string, dayOf: (at: Date) => string): Map<string, CourierCashDay> {
  const byDay = new Map<string, CourierCashRow[]>();
  for (const row of rows) {
    if (!row.at || (row.currencyCode !== null && row.currencyCode !== currency)) continue;
    const day = dayOf(row.at);
    byDay.set(day, [...(byDay.get(day) ?? []), row]);
  }
  return new Map(
    [...byDay].map(([day, closed]) => {
      const { codCollected, fees, delivered, returned } = courierCash(closed, currency);
      return [day, {
        codCollected, fees, delivered, returned,
        codMissing: closed.filter((row) => row.status === 'DELIVERED' && row.codAmount === null).length,
        feesMissing: closed.filter((row) => row.shippingFee === null && row.codFee === null).length,
      }];
    }),
  );
}

export function gatewayCash(rows: GatewayCashRow[], currency: string) {
  let paid = 0;
  let refunded = 0;
  let fees = 0;
  let transactions = 0;
  let withoutFee = 0;
  let otherCurrency = 0;
  for (const row of rows) {
    if (row.amount === null) continue;
    if (row.currencyCode !== null && row.currencyCode !== currency) {
      otherCurrency += 1;
      continue;
    }
    if (row.status === 'REFUNDED') {
      // Money handed back to the shopper. It is not a payment, so it adds no fee and is not counted as one.
      refunded += row.amount;
      continue;
    }
    transactions += 1;
    paid += row.amount;
    if (row.fee === null) withoutFee += 1;
    else fees += row.fee;
  }
  return {
    paid: round(paid),
    refunded: round(refunded),
    fees: round(fees),
    net: round(paid - refunded - fees),
    transactions,
    withoutFee,
    otherCurrency,
  };
}

export function buildMoneyFlow(input: {
  currency: string;
  netRevenue: Line;
  netProfit: Line;
  courier: { connected: boolean; rows: CourierCashRow[] };
  gateways: { connected: boolean; rows: GatewayCashRow[] };
}): MoneyFlow {
  const stages: FlowStage[] = [
    fromLine('SHOPIFY_SALES', 'Shopify sales', 'SHOPIFY', input.netRevenue),
    fromLine('AFTER_COSTS', 'After product cost and every other cost', 'METRICO', input.netProfit),
  ];

  const courier =
    input.courier.connected || input.courier.rows.length > 0
      ? { connected: input.courier.connected, ...courierCash(input.courier.rows, input.currency) }
      : null;
  if (courier) {
    const partial = courier.withoutAmount > 0;
    const notes: string[] = [];
    if (courier.withoutAmount > 0)
      notes.push(
        `${courier.withoutAmount} shipments have no amount or fee from Bosta, so they are left out.`,
      );
    if (courier.otherCurrency > 0)
      notes.push(`${courier.otherCurrency} shipments in another currency are left out.`);
    stages.push({
      id: 'COURIER_CASH',
      label: 'Bosta collected, after its fees',
      amount: partial ? null : courier.net,
      knownAmount: courier.net,
      state: partial ? 'PARTIAL' : 'KNOWN',
      source: 'BOSTA',
      notes,
    });
  } else {
    stages.push({
      id: 'COURIER_CASH',
      label: 'Bosta collected, after its fees',
      amount: null,
      knownAmount: 0,
      state: 'NOT_CONNECTED',
      source: 'BOSTA',
      notes: ['Connect Bosta to see the cash it collected for you.'],
    });
  }

  const gateways =
    input.gateways.connected || input.gateways.rows.length > 0
      ? { connected: input.gateways.connected, ...gatewayCash(input.gateways.rows, input.currency) }
      : null;
  if (gateways) {
    const partial = gateways.withoutFee > 0;
    const notes: string[] = ['Only payments matched to a Shopify order are counted.'];
    if (gateways.refunded > 0) notes.push(`${gateways.refunded} refunded to shoppers is taken off.`);
    if (gateways.withoutFee > 0)
      notes.push(
        `${gateways.withoutFee} payments have no fee from the gateway, so their fee is not taken off.`,
      );
    if (gateways.otherCurrency > 0)
      notes.push(`${gateways.otherCurrency} payments in another currency are left out.`);
    stages.push({
      id: 'GATEWAY_CASH',
      label: 'Card payments, after gateway fees',
      amount: partial ? null : gateways.net,
      knownAmount: gateways.net,
      state: partial ? 'PARTIAL' : 'KNOWN',
      source: 'PAYMENT_GATEWAYS',
      notes,
    });
  } else {
    stages.push({
      id: 'GATEWAY_CASH',
      label: 'Card payments, after gateway fees',
      amount: null,
      knownAmount: 0,
      state: 'NOT_CONNECTED',
      source: 'PAYMENT_GATEWAYS',
      notes: ['Connect Paymob or Kashier to see the card payments you received.'],
    });
  }

  const cash = stages.filter(
    (s) => (s.id === 'COURIER_CASH' || s.id === 'GATEWAY_CASH') && s.state !== 'NOT_CONNECTED',
  );
  const received =
    cash.length === 0
      ? { amount: null, knownAmount: 0, state: 'NOT_CONNECTED' as const }
      : {
          amount: cash.every((s) => s.state === 'KNOWN')
            ? round(cash.reduce((sum, s) => sum + s.knownAmount, 0))
            : null,
          knownAmount: round(cash.reduce((sum, s) => sum + s.knownAmount, 0)),
          state: (cash.every((s) => s.state === 'KNOWN') ? 'KNOWN' : 'PARTIAL') as FlowState,
        };

  return { stages, received, courier, gateways };
}
