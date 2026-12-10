export const DEVICE_CLASSES = ['MOBILE', 'TABLET', 'DESKTOP', 'UNKNOWN'] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

// Class only. The raw user agent is never stored. A missing or unreadable header is UNKNOWN,
// which is different from "not captured" (null on rows that existed before capture).
export function classifyDeviceClass(userAgent: string | null | undefined): DeviceClass {
  const ua = userAgent?.trim().slice(0, 1024);
  if (!ua) return 'UNKNOWN';
  if (/ipad|tablet|kindle|silk|playbook/i.test(ua)) return 'TABLET';
  // Android tablets omit the "Mobile" token; Android phones include it.
  if (/android/i.test(ua)) return /mobile/i.test(ua) ? 'MOBILE' : 'TABLET';
  if (/iphone|ipod|mobile|windows phone|blackberry|opera mini/i.test(ua)) return 'MOBILE';
  if (/windows nt|macintosh|mac os x|x11|linux|cros/i.test(ua)) return 'DESKTOP';
  return 'UNKNOWN';
}
