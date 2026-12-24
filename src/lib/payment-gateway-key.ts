/**
 * `Cash on Delivery (COD)` becomes `cash_on_delivery_cod`: the form gateways are stored and fee rules are keyed by.
 * Letters of every script are kept, because a merchant can name a manual payment method in Arabic.
 */
export const gatewayKeyOf = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
