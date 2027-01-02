/**
 * One form for a parcel's tracking number, so the number a merchant saved on a Shopify order can be compared with the courier's.
 * Spaces, a leading `#`, letter case and Arabic digits make no difference. Nothing else is changed: two numbers match only when they
 * are the same number. Null for a text that cannot be a tracking number.
 */
export function trackingKey(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const key = value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, '')
    .replace(/^#/, '')
    .toUpperCase();
  return /^[A-Z0-9-]{5,64}$/.test(key) && /\d/.test(key) ? key : null;
}
