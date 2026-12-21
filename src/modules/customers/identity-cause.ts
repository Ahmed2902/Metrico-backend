/**
 * Why customer identity is not captured, and the one thing to do about it. Pure.
 * "Customers are not captured" alone sends a merchant nowhere; this names the cause from facts Metrico already holds.
 * It never guesses: with no evidence for any cause it says the cause is not known and what to check.
 */
export type IdentityCause = 'SYNC_SWITCHED_OFF' | 'SHOPIFY_APPROVAL_MISSING' | 'ORDERS_SYNCED_BEFORE_SWITCH_ON' | 'NOT_KNOWN';

export interface IdentityCauseInput {
  /** SHOPIFY_ORDER_CUSTOMER_SYNC on this deployment. */
  customerSyncEnabled: boolean;
  /** Mode of the latest finished order-history import, e.g. BACKFILL_BASIC, or null when there is none. */
  lastImportMode: string | null;
  /** True when the latest order-history import for the store ended ACCESS_DENIED at some point after the sync was switched on. */
  lastImportWasDenied: boolean;
}

export function identityCause(input: IdentityCauseInput): { cause: IdentityCause; message: string; nextStep: string } {
  if (!input.customerSyncEnabled) {
    return {
      cause: 'SYNC_SWITCHED_OFF',
      message: 'Customer sync is switched off for this Metrico deployment, so orders are imported without a customer.',
      nextStep: 'Ask Metrico support to switch customer sync on, then re-import order history.',
    };
  }
  if (input.lastImportMode === 'BACKFILL_BASIC' || input.lastImportWasDenied) {
    return {
      cause: 'SHOPIFY_APPROVAL_MISSING',
      message: 'Shopify refused the customer fields on the last order import, so Metrico imported orders without them. This happens until the app has protected customer data approval.',
      nextStep: 'In the Shopify Partner dashboard, finish the protected customer data request for this app (customer and address), then re-import order history.',
    };
  }
  if (input.lastImportMode !== null) {
    return {
      cause: 'ORDERS_SYNCED_BEFORE_SWITCH_ON',
      message: 'The last import ran with customer sync on, but these orders have no customer: they were imported earlier, or they are guest checkouts.',
      nextStep: 'Re-import order history once so older orders pick up their customer.',
    };
  }
  return { cause: 'NOT_KNOWN', message: 'Metrico has no record of an order import that could explain this.', nextStep: 'Open Settings, Integrations and run an order import, then check again.' };
}
