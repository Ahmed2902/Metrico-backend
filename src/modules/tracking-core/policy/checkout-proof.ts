import { createHash } from 'node:crypto';

// Store-scoped digest of a Shopify customer id for analytics (AHM-187). The id itself is never stored.
export function customerProofHash(storeId: string, customerId: string) {
  return createHash('sha256').update(JSON.stringify(['metrico-customer-v1', storeId, customerId])).digest('hex');
}

// Retain a store-scoped digest, not a reusable canonical checkout credential.
export function checkoutProofHash(storeId: string, token: string | null | undefined) {
  return token ? createHash('sha256').update(JSON.stringify(['metrico-checkout-v1', storeId, token])).digest('hex') : null;
}
