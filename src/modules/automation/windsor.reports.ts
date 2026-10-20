import { z } from 'zod';
import { AppError } from '../../errors/app-error.js';
import { windsorAccountId } from './windsor.client.js';

export const WINDSOR_ACCOUNT_FIELDS = [
  'account_id',
  'account_name',
  'account_currency',
  'date',
  'spend',
  'impressions',
  'clicks',
  'reach',
  'actions_offsite_conversion_fb_pixel_purchase',
  'action_values_offsite_conversion_fb_pixel_purchase',
];
export const WINDSOR_AD_FIELDS = [
  ...WINDSOR_ACCOUNT_FIELDS.filter((k) => k !== 'reach'),
  'campaign_id',
  'campaign',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'url_tags',
];
const decimal = z
  .union([z.string(), z.number().finite()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,15}(?:\.\d{1,9})?$/));
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(v + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
  });
const schema = z.object({
  account_id: windsorAccountId,
  account_currency: z.string().regex(/^[A-Z]{3}$/),
  date: day,
  account_name: z.string().max(500).optional(),
  spend: decimal,
  impressions: decimal,
  clicks: decimal,
  reach: decimal.nullish(),
  campaign_id: z
    .string()
    .regex(/^\d{1,30}$/)
    .optional(),
  campaign: z.string().max(500).optional(),
  adset_id: z
    .string()
    .regex(/^\d{1,30}$/)
    .optional(),
  adset_name: z.string().max(500).optional(),
  ad_id: z
    .string()
    .regex(/^\d{1,30}$/)
    .optional(),
  ad_name: z.string().max(500).optional(),
  url_tags: z.string().max(4096).nullish(),
  actions_offsite_conversion_fb_pixel_purchase: decimal.nullish(),
  action_values_offsite_conversion_fb_pixel_purchase: decimal.nullish(),
});

export function parseWindsorReports(
  accountId: string,
  accountRows: unknown[],
  adRows: unknown[],
  from: string,
  to: string,
) {
  const rows: Array<{
    level: string;
    entityId: string;
    reportDate: Date;
    currency: string;
    metrics: Record<string, string | Array<{ action_type: string; value: string }>>;
  }> = [];
  const keys = new Set<string>(),
    currencies = new Set<string>();
  for (const [level, source] of [
    ['account', accountRows],
    ['ad', adRows],
  ] as const) {
    for (const value of source) {
      const result = schema.safeParse(value);
      if (!result.success)
        throw new AppError(
          'Windsor returned invalid daily report fields. No rows were saved.',
          502,
          'WINDSOR_REPORT_INVALID',
        );
      const r = result.data;
      if (r.account_id !== accountId || r.date < from || r.date > to)
        throw new AppError(
          'Windsor returned another account or an unexpected date. No rows were saved.',
          409,
          'WINDSOR_REPORT_SCOPE_MISMATCH',
        );
      if (level === 'ad' && (!r.ad_id || !r.adset_id || !r.campaign_id))
        throw new AppError(
          'Windsor omitted the ad hierarchy. No rows were saved.',
          502,
          'WINDSOR_REPORT_INVALID',
        );
      const entityId = level === 'account' ? accountId : r.ad_id!;
      const key = `${level}:${entityId}:${r.date}`;
      if (keys.has(key))
        throw new AppError(
          'Windsor returned duplicate daily rows. No rows were saved.',
          502,
          'WINDSOR_REPORT_DUPLICATE',
        );
      keys.add(key);
      currencies.add(r.account_currency);
      const metrics: (typeof rows)[number]['metrics'] = {
        account_id: r.account_id,
        account_currency: r.account_currency,
        date_start: r.date,
        date_stop: r.date,
        spend: r.spend,
        impressions: r.impressions,
        clicks: r.clicks,
      };
      for (const [key, val] of Object.entries({
        account_name: r.account_name,
        campaign_id: r.campaign_id,
        campaign_name: r.campaign,
        adset_id: r.adset_id,
        adset_name: r.adset_name,
        ad_id: r.ad_id,
        ad_name: r.ad_name,
        url_tags: r.url_tags,
        ...(level === 'account' ? { reach: r.reach } : {}),
      }))
        if (val != null) metrics[key] = val;
      if (r.actions_offsite_conversion_fb_pixel_purchase != null)
        metrics.actions = [
          {
            action_type: 'offsite_conversion.fb_pixel_purchase',
            value: r.actions_offsite_conversion_fb_pixel_purchase,
          },
        ];
      if (r.action_values_offsite_conversion_fb_pixel_purchase != null)
        metrics.action_values = [
          {
            action_type: 'offsite_conversion.fb_pixel_purchase',
            value: r.action_values_offsite_conversion_fb_pixel_purchase,
          },
        ];
      rows.push({
        level,
        entityId,
        reportDate: new Date(r.date + 'T00:00:00Z'),
        currency: r.account_currency,
        metrics,
      });
    }
  }
  if (currencies.size > 1)
    throw new AppError(
      'Windsor returned conflicting account currencies.',
      409,
      'WINDSOR_CURRENCY_CONFLICT',
    );
  return rows;
}
