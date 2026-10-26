import type { Request, Response, NextFunction } from 'express';

const paidSections = new Set(['advertising', 'blended', 'paidMedia', 'providerEvidence']);
const paidMetrics = new Set([
  'adSpend',
  'metaSpend',
  'spend',
  'roas',
  'providerRoas',
  'mer',
  'contributionAfterAds',
  'providerConversionValue',
  'providerConversions',
]);

export function commerceOnlyPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(commerceOnlyPayload);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key === 'intelligence') return [key, { available: false, data: null }];
      if (paidSections.has(key)) return [key, Array.isArray(item) ? [] : null];
      if (paidMetrics.has(key)) return [key, null];
      if (key.startsWith('sameCurrency') && (key.includes('Spend') || key.includes('Ad'))) {
        return [key, typeof item === 'boolean' ? false : { current: false, comparison: false }];
      }
      return [key, commerceOnlyPayload(item)];
    }),
  );
}

export function restrictAdvertisingResponse(_req: Request, res: Response, next: NextFunction) {
  if (res.locals.billing?.entitlements?.productAds !== false) return next();
  const send = res.json.bind(res);
  res.json = ((body: unknown) => send(commerceOnlyPayload(body))) as Response['json'];
  next();
}
