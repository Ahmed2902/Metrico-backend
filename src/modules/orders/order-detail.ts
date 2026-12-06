/**
 * The one-call order sidebar. Pure helpers: every section either has data or says why it does not, so a page
 * never has to guess whether a missing value is zero (it is not; it is Unknown).
 */
export type Section<T> = { state: 'AVAILABLE'; data: T } | { state: 'UNAVAILABLE'; code: string; reason: string };

export async function section<T>(read: () => Promise<T>): Promise<Section<T>> {
  try {
    return { state: 'AVAILABLE', data: await read() };
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'SECTION_FAILED';
    const reason = error instanceof Error ? error.message : 'This section could not be read';
    return { state: 'UNAVAILABLE', code, reason };
  }
}

export interface CustomerFacts {
  customerOrderIndex: number | null;
  daysToConversion: number | null;
  customerJourneyReady: boolean | null;
}

export function customerKind(facts: CustomerFacts) {
  const { customerOrderIndex: index } = facts;
  if (index === null) {
    return {
      kind: 'UNKNOWN' as const,
      orderNumber: null,
      reason: 'The customer order sequence is not available for this order (customer data is not synced or the order has no customer)',
    };
  }
  return { kind: index <= 1 ? ('NEW' as const) : ('RETURNING' as const), orderNumber: index, reason: null };
}

export interface FlagInput {
  isTest: boolean;
  isB2B: boolean;
  cancelledAt: Date | null;
  financialStatus: string | null;
  fulfilmentStatus: string | null;
  hasShipment: boolean;
  courierConnected: boolean;
  refundedQuantity: number;
  regionStatus: string | null;
}

export interface OrderFlag {
  code: string;
  severity: 'INFO' | 'WARNING';
  message: string;
}

/** Facts worth a badge in the sidebar. Only states that are really known produce a flag. */
export function orderFlags(input: FlagInput): OrderFlag[] {
  const flags: OrderFlag[] = [];
  if (input.isTest) flags.push({ code: 'TEST_ORDER', severity: 'INFO', message: 'Test order, excluded from every total' });
  if (input.isB2B) flags.push({ code: 'B2B_ORDER', severity: 'INFO', message: 'Business (B2B) order' });
  if (input.cancelledAt) flags.push({ code: 'CANCELLED', severity: 'INFO', message: 'Cancelled in Shopify' });
  if (input.refundedQuantity > 0) flags.push({ code: 'HAS_REFUNDS', severity: 'INFO', message: `${input.refundedQuantity} unit(s) refunded` });
  if (input.courierConnected && !input.hasShipment && input.fulfilmentStatus?.toUpperCase() === 'FULFILLED' && !input.cancelledAt) {
    flags.push({ code: 'FULFILLED_NO_SHIPMENT', severity: 'WARNING', message: 'Fulfilled in Shopify but no courier shipment is linked' });
  }
  if (input.regionStatus === 'UNMATCHED') flags.push({ code: 'REGION_UNMATCHED', severity: 'INFO', message: 'The shipping region could not be matched to a known region' });
  return flags;
}
