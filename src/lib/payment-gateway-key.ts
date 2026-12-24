/**
 * `Cash on Delivery (COD)` becomes `cash_on_delivery_cod`: the form gateways are stored and fee rules are keyed by.
 * Letters of every script are kept, because a merchant can name a manual payment method in Arabic. The same name typed
 * with other Unicode forms (NFKC) or with diacritics gets the same key. Symbols are cut first, or NFKC would turn `™` into
 * the letters `TM`.
 */
export const gatewayKeyOf = (name: string): string =>
  name
    .replace(/\p{S}+/gu, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
