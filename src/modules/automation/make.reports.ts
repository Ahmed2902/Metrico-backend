import { z } from 'zod';
import { AD_FIELDS, REPORT_FIELDS } from './make.blueprints.js';
import { object } from './make.client.js';
import { AppError } from '../../errors/app-error.js';

const id = z.string().regex(/^\d{1,30}$/);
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
const actions = z
  .array(z.object({ action_type: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/), value: decimal }))
  .max(300);
const strings = new Set([
  'account_name',
  'campaign_name',
  'adset_name',
  'ad_name',
  'objective',
  'optimization_goal',
  'quality_ranking',
  'engagement_rate_ranking',
  'conversion_rate_ranking',
]);
const lists = new Set([
  'actions',
  'action_values',
  'unique_actions',
  'cost_per_action_type',
  'conversions',
  'conversion_values',
  'purchase_roas',
  'website_purchase_roas',
  'outbound_clicks',
  'unique_outbound_clicks',
  ...AD_FIELDS.filter((k) => k.startsWith('video_')),
]);
const shape: Record<string, z.ZodType> = {};
for (const key of AD_FIELDS)
  shape[key] = (
    strings.has(key) ? z.string().max(500) : lists.has(key) ? actions : decimal
  ).optional();
const schema = z.object({
  ...shape,
  account_id: id,
  account_currency: z.string().regex(/^[A-Z]{3}$/),
  date_start: day,
  date_stop: day,
  spend: decimal,
  impressions: decimal,
  clicks: decimal,
});

export function parseMakeReports(
  outputs: Record<string, unknown>,
  accountId: string,
  observedAt = new Date(),
) {
  const rows: Array<{
    level: 'account' | 'ad';
    entityId: string;
    reportDate: Date;
    currency: string;
    metrics: Record<string, unknown>;
  }> = [];
  for (const level of ['account', 'ad'] as const) {
    const source = outputs[level + '_reports'];
    if (!Array.isArray(source))
      throw new AppError(
        'Make did not return both daily report arrays. Empty successful reports must be empty arrays.',
        502,
        'MAKE_REPORT_INCOMPLETE',
      );
    if (source.length >= 1000)
      throw new AppError(
        'The report reached its safety cap. Narrow the account/date range before importing; partial reports are not saved.',
        409,
        'MAKE_REPORT_TRUNCATED',
      );
    for (const item of source) {
      const raw = object(item),
        report = object(raw.report ?? item);
      const row = schema.safeParse(report);
      if (!row.success)
        throw new AppError(
          'Make returned an invalid report row. Restore the template fields and daily time increment.',
          502,
          'MAKE_REPORT_INVALID',
        );
      const r = row.data;
      if (r.account_id !== accountId.replace(/^act_/, ''))
        throw new AppError(
          'The report account differs from this store’s verified connection.',
          409,
          'MAKE_REPORT_ACCOUNT_MISMATCH',
        );
      const at = new Date(r.date_start + 'T00:00:00Z');
      if (
        r.date_start !== r.date_stop ||
        at.getTime() > observedAt.getTime() + 86_400_000 ||
        at.getTime() < observedAt.getTime() - 731 * 86_400_000
      )
        throw new AppError(
          'Report rows require one valid account-calendar day within the last two years.',
          502,
          'MAKE_REPORT_DATE_INVALID',
        );
      const entityId = level === 'account' ? r.account_id : id.parse(report.ad_id);
      if (level === 'ad') {
        id.parse(report.campaign_id);
        id.parse(report.adset_id);
      }
      const allowed = level === 'account' ? REPORT_FIELDS : AD_FIELDS;
      const values = r as Record<string, unknown>;
      const metrics = Object.fromEntries(
        allowed.filter((k) => values[k] !== undefined).map((k) => [k, values[k]]),
      );
      rows.push({ level, entityId, reportDate: at, currency: r.account_currency, metrics });
    }
  }
  const keys = rows.map((r) => `${r.level}:${r.entityId}:${r.reportDate.toISOString()}`);
  if (new Set(keys).size !== keys.length)
    throw new AppError(
      'Make returned duplicate daily rows or breakdowns.',
      502,
      'MAKE_REPORT_DUPLICATES',
    );
  if (new Set(rows.map((r) => r.currency)).size > 1)
    throw new AppError('Account currencies cannot be mixed.', 409, 'MAKE_CURRENCY_CONFLICT');
  return rows;
}
