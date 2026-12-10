import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { env } from '../../../config/env.js';

export const RECEIPT_DAYS = 14;
export const cartReceiptClaimsSchema = z.object({ v: z.literal(1), storeId: z.uuid(), eventId: z.uuid(),
  generation: z.iso.datetime(), cartHash: z.string().regex(/^[a-f0-9]{64}$/), expires: z.number().int() });
export function cartProofHash(storeId: string, token: string | null | undefined) {
  const canonical = token?.split('?')[0];
  if (!canonical || !/^[A-Za-z0-9_-]{16,256}$/.test(canonical)) return null;
  return createHash('sha256').update(JSON.stringify(['metrico-cart-v1', storeId, canonical])).digest('hex');
}
function signature(body: string) {
  return createHmac('sha256', env.JWT_ACCESS_SECRET).update('metrico-cart-recovery-v1:' + body).digest('base64url');
}
export function signCartReceipt(input: z.infer<typeof cartReceiptClaimsSchema>) {
  const body = Buffer.from(JSON.stringify(cartReceiptClaimsSchema.parse(input))).toString('base64url');
  return body + '.' + signature(body);
}
export function verifyCartReceipt(value: string | undefined, storeId: string, cartToken: string | null | undefined, now = Date.now()) {
  if (!value || value.length > 2048) return null;
  const [body, sig, extra] = value.split('.');
  if (!body || !sig || extra) return null;
  const actual = Buffer.from(sig), expected = Buffer.from(signature(body));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const c = cartReceiptClaimsSchema.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    if (c.storeId !== storeId || c.cartHash !== cartProofHash(storeId, cartToken) || c.expires <= now) return null;
    return c;
  } catch { return null; }
}

