import { createHash } from 'node:crypto';
import { AppError } from '../../errors/app-error.js';
import { object, type JsonObject } from './make.client.js';

export type MakeKind = 'insights' | 'capi';
type Module = {
  id: number;
  module: string;
  version: number;
  parameters?: JsonObject;
  mapper?: JsonObject;
  flags?: JsonObject;
  filter?: JsonObject;
  metadata?: JsonObject;
};
const input = (name: string, type: string, extra: JsonObject = {}) => ({ name, type, ...extra });
export const REPORT_FIELDS = [
  'date_start',
  'date_stop',
  'account_id',
  'account_name',
  'account_currency',
  'spend',
  'impressions',
  'reach',
  'clicks',
  'unique_clicks',
  'inline_link_clicks',
  'outbound_clicks',
  'unique_outbound_clicks',
  'cpc',
  'cpm',
  'ctr',
  'frequency',
  'actions',
  'action_values',
  'unique_actions',
  'cost_per_action_type',
  'conversions',
  'conversion_values',
  'purchase_roas',
  'website_purchase_roas',
  'objective',
  'optimization_goal',
];
export const AD_FIELDS = [
  ...REPORT_FIELDS,
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'video_play_actions',
  'video_thruplay_watched_actions',
  'video_avg_time_watched_actions',
  'video_p25_watched_actions',
  'video_p50_watched_actions',
  'video_p75_watched_actions',
  'video_p95_watched_actions',
  'video_p100_watched_actions',
  'quality_ranking',
  'engagement_rate_ranking',
  'conversion_rate_ranking',
];
export const USER_FIELDS = ['fbc', 'fbp', 'client_ip_address', 'client_user_agent'];

export function makeTemplate(kind: MakeKind) {
  const flow: Module[] = [{ id: 1, module: 'scenario-service:StartSubscenario', version: 2 }];
  let inputSpec: JsonObject[];
  let outputSpec: JsonObject[];
  if (kind === 'insights') {
    inputSpec = [input('date_preset', 'text', { default: 'last_7d', required: true })];
    for (const [id, level, fields] of [
      [2, 'account', REPORT_FIELDS],
      [4, 'ad', AD_FIELDS],
    ] as const) {
      flow.push({
        id,
        module: 'facebook-insights:GetAdAccountInsights',
        version: 1,
        parameters: {},
        mapper: {
          type: 'adAccount',
          business: '',
          adAccount: '',
          level,
          fields,
          limit: 1000,
          specify_date: 'date_preset',
          date_preset: '{{1.date_preset}}',
          time_increment: '1',
          action_report_time: 'impression',
          use_account_attribution_setting: true,
        },
      });
      flow.push({
        id: id + 1,
        module: 'builtin:BasicAggregator',
        version: 1,
        parameters: { feeder: id },
        mapper: { report: `{{\`${id}\`}}` },
        flags: { stopIfEmpty: false },
      });
    }
    outputSpec = ['account_reports', 'ad_reports'].map((n) => input(n, 'any'));
    flow.push({
      id: 6,
      module: 'scenario-service:ReturnData',
      version: 2,
      mapper: { account_reports: '{{3.array}}', ad_reports: '{{5.array}}' },
    });
  } else {
    inputSpec = [
      input('mode', 'text', { default: 'TEST', required: true }),
      input('test_event_code', 'text'),
      input('advertising_permitted', 'boolean', { default: false }),
      input('event_name', 'text', { required: true }),
      input('event_id', 'text', { required: true }),
      input('event_time', 'date', { required: true }),
      input('event_source_url', 'url', { required: true }),
      input('user_data', 'collection', { spec: USER_FIELDS.map((n) => input(n, 'text')) }),
      input('value', 'number'),
      input('currency', 'text'),
      input('order_id', 'text'),
      input('custom_data', 'array', {
        spec: [
          input('name', 'text', { required: true }),
          input('value', 'any', { required: true }),
        ],
      }),
    ];
    flow.push({
      id: 2,
      module: 'facebook-conversions-api:SendEvent',
      version: 2,
      parameters: {},
      filter: {
        name: 'Explicit test or permitted live event',
        conditions: [
          [
            { a: '{{1.mode}}', o: 'text:equal', b: 'TEST' },
            { a: '{{trim(1.test_event_code)}}', o: 'text:notequal', b: '' },
          ],
          [
            { a: '{{1.mode}}', o: 'text:equal', b: 'LIVE' },
            { a: '{{1.advertising_permitted}}', o: 'boolean:equal', b: true },
          ],
        ],
      },
      mapper: {
        pixelId: '',
        ldu: false,
        test_event_code: '{{if(1.mode = "TEST"; 1.test_event_code; ignore)}}',
        data: [
          {
            event_id: '{{1.event_id}}',
            event_name: '{{1.event_name}}',
            event_time: '{{1.event_time}}',
            action_source: 'website',
            event_source_url: '{{1.event_source_url}}',
            user_data: {
              ...Object.fromEntries(USER_FIELDS.map((n) => [n, `{{1.user_data.${n}}}`])),
              external_id: '{{if(1.mode = "TEST"; sha256(1.event_id); ignore)}}',
            },
            custom_data_value: '{{1.value}}',
            custom_data_currency: '{{1.currency}}',
            custom_data_order_id: '{{1.order_id}}',
            custom_data: '{{1.custom_data}}',
          },
        ],
      },
    });
    flow.push({
      id: 3,
      module: 'scenario-service:ReturnData',
      version: 2,
      mapper: {
        event_id: '{{1.event_id}}',
        events_received: '{{2.events_received}}',
        fbtrace_id: '{{2.fbtrace_id}}',
      },
    });
    outputSpec = [
      input('event_id', 'text'),
      input('events_received', 'number'),
      input('fbtrace_id', 'text'),
    ];
  }
  // No account, pixel, connection or store secret is included in these reusable drafts.
  return {
    blueprint: {
      name: `Metrico | Meta ${kind === 'capi' ? 'CAPI' : 'Insights'}`,
      flow: flow.map((m, i) => ({ ...m, metadata: { designer: { x: i * 280, y: 0 } } })),
      metadata: {
        version: 1,
        scenario: {
          sequential: true,
          confidential: true,
          autoCommit: true,
          roundtrips: 1,
          maxErrors: 1,
        },
        designer: { orphans: [] },
      },
    },
    metadata: { input_spec: inputSpec, output_spec: outputSpec },
    scheduling: { type: 'on-demand' },
  };
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );
export function verifyBlueprint(kind: MakeKind, raw: unknown) {
  const blueprint = object(typeof raw === 'string' ? JSON.parse(raw) : raw);
  if (!Array.isArray(blueprint.flow))
    throw new AppError('Save the Metrico template in Make first.', 409, 'MAKE_TEMPLATE_REQUIRED');
  const expected = makeTemplate(kind).blueprint.flow;
  const connections = new Set<number>();
  let accountId = '';
  let pixelId = '';
  let businessId = '';
  const clean = (row: unknown, i: number) => {
    const m = object(row),
      parameters = { ...object(m.parameters) },
      mapper = { ...object(m.mapper) };
    if (String(m.module).startsWith('facebook-')) {
      const connection = Number(parameters.__IMTCONN__);
      if (!Number.isSafeInteger(connection) || connection <= 0)
        throw new AppError(
          'Authorize your own Meta connection in each Facebook module in Make.',
          409,
          'MAKE_META_AUTH_REQUIRED',
        );
      connections.add(connection);
      delete parameters.__IMTCONN__;
      if (kind === 'insights') {
        const account = String(mapper.adAccount),
          business = String(mapper.business);
        if (
          !/^act_\d{1,30}$/.test(account) ||
          !/^\d{1,30}$/.test(business) ||
          (accountId && accountId !== account) ||
          (businessId && businessId !== business)
        )
          throw new AppError(
            'Select the same Meta business and ad account in both Insights modules.',
            409,
            'MAKE_ACCOUNT_REQUIRED',
          );
        accountId = account;
        businessId = business;
        mapper.adAccount = '';
        mapper.business = '';
      } else {
        pixelId = String(mapper.pixelId);
        if (!/^\d{1,30}$/.test(pixelId))
          throw new AppError(
            'Select your Meta pixel explicitly in the CAPI module.',
            409,
            'MAKE_PIXEL_REQUIRED',
          );
        mapper.pixelId = '';
      }
    }
    // Restore/designer/interface labels may change in the editor. Executable extra domains,
    // routes, filters, functions and fields must match the distributed template exactly.
    const ignored = new Set([
      'metadata',
      'restore',
      'id',
      'module',
      'version',
      'parameters',
      'mapper',
      'flags',
      'filter',
    ]);
    if (Object.keys(m).some((k) => !ignored.has(k)))
      throw new AppError(
        'Use an unchanged Metrico template; extra executable modules or settings are not supported.',
        409,
        'MAKE_TEMPLATE_CHANGED',
      );
    const e = expected[i];
    const got = {
      id: m.id,
      module: m.module,
      version: m.version,
      parameters,
      mapper,
      flags: m.flags ?? {},
      filter: m.filter ?? {},
    };
    const want = {
      id: e?.id,
      module: e?.module,
      version: e?.version,
      parameters: e?.parameters ?? {},
      mapper: e?.mapper ?? {},
      flags: e?.flags ?? {},
      filter: e?.filter ?? {},
    };
    if (stable(got) !== stable(want))
      throw new AppError(
        'The scenario mapping differs from the Metrico template. Restore its mappings and select only your connection and assets.',
        409,
        'MAKE_TEMPLATE_CHANGED',
      );
    return got;
  };
  if (blueprint.flow.length !== expected.length)
    throw new AppError(
      'Use exactly the modules in the Metrico template.',
      409,
      'MAKE_TEMPLATE_CHANGED',
    );
  const normalized = blueprint.flow.map(clean);
  if (connections.size !== 1)
    throw new AppError(
      'Use one merchant-owned Meta connection per scenario.',
      409,
      'MAKE_CONNECTION_MISMATCH',
    );
  return {
    connectionId: [...connections][0]!,
    accountId,
    pixelId,
    businessId,
    fingerprint: createHash('sha256').update(stable(normalized)).digest('hex'),
  };
}
