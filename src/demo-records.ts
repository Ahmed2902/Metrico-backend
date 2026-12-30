import { addDateDays, startOfStoreDate, storeDate } from './lib/store-dates.js';
import { AUDIT_ACTIONS, matchRule, redactMetadata, type AuditAction } from './modules/audit/index.js';
import { evaluateUrgentAlerts, type UrgentAlertInput } from './modules/business-alerts/index.js';
import { demoId } from './modules/demo/demo.fixture.js';
import { demoRecordSubjects, seedDemoRecords } from './modules/demo/demo.repository.js';
import type { MEMORY_KINDS } from './modules/memory/index.js';

/**
 * What a store that has used Metrico for two months has around its numbers: notes in Memory, a history of who changed what, and alerts that
 * went out. Every note is about something the demo really holds (the two price changes, the campaign that got more budget, the restock that
 * is waiting), the lines of the history come from the audit catalogue and the wording of the alerts from the alert rules.
 */

/** Same people as the sample team of the app. They cannot sign in: the demo database is temporary. */
export const DEMO_PEOPLE = {
  owner: { id: demoId('demo-owner'), label: 'owner@example.test' },
  admin: { id: demoId('demo-admin'), label: 'admin@example.test' },
} as const;
type Person = keyof typeof DEMO_PEOPLE;

export async function seedDemoStoreRecords({ storeId, now }: { storeId: string; now: Date }) {
  const subjects = await demoRecordSubjects(storeId);
  const { ianaTimezone: timeZone, currencyCode } = subjects.store;
  const today = storeDate(now, timeZone);
  const day = (ago: number) => addDateDays(today, -ago);
  /** An hour of a day in the store, never later than now. */
  const at = (ago: number, hour: number, minute = 0) => new Date(Math.min(now.getTime() - (24 - hour) * 60_000, startOfStoreDate(day(ago), timeZone).getTime() + hour * 3_600_000 + minute * 60_000));
  const id = (key: string) => demoId(`${storeId}:${key}`);

  // --- Memory ---
  const { raised, cut, campaign, waiting } = subjects;
  type Note = { key: string; kind: (typeof MEMORY_KINDS)[number]; ago: number; title: string; body: string; ai?: boolean; related?: { type: 'PRODUCT' | 'CAMPAIGN'; id: string; label: string }; occurred?: number; followUp?: number; archived?: boolean };
  const product = (p: { id: string; title: string }) => ({ type: 'PRODUCT' as const, id: p.id, label: p.title });
  const notes: Array<Note | null> = [
    { key: 'supplier', kind: 'FACT', ago: 52, title: 'Nile Textiles takes 30% up front', body: 'The rest is paid when the order arrives. They need the size labels with the order, or it leaves a week later.' },
    { key: 'answers', kind: 'PREFERENCE', ago: 44, ai: true, title: 'Lead with the money, then the reason', body: 'The owner wants the amount first and at most three points in every answer.' },
    { key: 'ideas', kind: 'NOTE', ago: 40, archived: true, title: 'Ideas for the mid-season sale', body: 'Bundle two shirts, free shipping over a set amount, or the welcome code again. We went with the welcome code.' },
    raised && { key: 'raise', kind: 'DECISION', ago: 31, occurred: 31, followUp: 17, related: product(raised), title: `Raised the price of ${raised.title}`, body: 'It sold well while its margin was thin. Look after two weeks whether it still sells, and whether it leaves more a day than before.' },
    cut && { key: 'cut', kind: 'DECISION', ago: 31, occurred: 31, followUp: 3, related: product(cut), title: `Lowered the price of ${cut.title}`, body: 'A test: a lower price should bring enough extra orders to pay for itself. If it does not, the old price comes back.' },
    campaign && { key: 'budget', kind: 'DECISION', ago: 30, occurred: 30, followUp: 16, related: { type: 'CAMPAIGN', id: campaign.id, label: campaign.name }, title: `Raised the budget of ${campaign.name}`, body: 'It earned well above its break-even two weeks in a row.' },
    raised && { key: 'raise-result', kind: 'OUTCOME', ago: 16, occurred: 16, related: product(raised), title: `The higher price of ${raised.title} works`, body: 'About as many orders as before, and each one leaves more. The new price stays.' },
    campaign && { key: 'budget-result', kind: 'OUTCOME', ago: 15, occurred: 15, ai: true, related: { type: 'CAMPAIGN', id: campaign.id, label: campaign.name }, title: `More budget did not help ${campaign.name}`, body: 'The same people saw the ads more often and bought less. Try new creatives before raising this budget again.' },
    waiting && { key: 'restock', kind: 'DECISION', ago: 3, occurred: 3, followUp: -4, related: { type: 'PRODUCT', id: waiting.id, label: waiting.name }, title: `Reordered ${waiting.name}`, body: 'The stock reached the point where a new order is due. Check in a week that it did not run out.' },
  ];
  const memories = notes.filter((note) => note !== null).map((note) => ({
    id: id(`memory:${note.key}`), storeId, kind: note.kind, title: note.title.slice(0, 120), body: note.body,
    source: note.ai ? ('AI' as const) : ('USER' as const), sourceClient: note.ai ? 'Claude' : null, createdByUserId: DEMO_PEOPLE.owner.id,
    relatedType: note.related?.type ?? null, relatedId: note.related?.id ?? null, relatedLabel: note.related?.label ?? null,
    occurredOn: note.occurred === undefined ? null : new Date(`${day(note.occurred)}T00:00:00Z`),
    followUpOn: note.followUp === undefined ? null : new Date(`${day(note.followUp)}T00:00:00Z`),
    archivedAt: note.archived ? at(note.ago - 10, 12) : null, createdAt: at(note.ago, 11), updatedAt: at(note.archived ? note.ago - 10 : note.ago, 11),
  }));

  // --- History ---
  const audit: Parameters<typeof seedDemoRecords>[1]['audit'] = [];
  const entry = (when: Date, who: Person | null, action: AuditAction, summary: string, target: { type: string | null; id: string | null } = { type: null, id: null }, metadata?: unknown) =>
    audit.push({
      id: id(`audit:${audit.length}`), storeId, action, category: AUDIT_ACTIONS[action].category, actorKind: who ? 'USER' : 'SYSTEM', actorUserId: who ? DEMO_PEOPLE[who].id : null, actorLabel: who ? DEMO_PEOPLE[who].label : null,
      targetType: target.type, targetId: target.id, summary, metadata: (redactMetadata(metadata) as never) ?? undefined, createdAt: when,
    });
  /** The line that this request would have written. */
  const change = (when: Date, who: Person, method: string, path: string, body: Record<string, unknown> = {}) => {
    const { rule, groups } = matchRule(method, path)!;
    const picked = Object.fromEntries((rule.pick ?? []).flatMap((key) => (body[key] === undefined ? [] : [[key, body[key]]])));
    entry(when, who, rule.action, rule.summary({ groups, body }), { type: rule.target?.type ?? null, id: rule.target ? (groups[rule.target.group] ?? null) : null }, picked);
  };
  for (const [provider, name, minute] of [['meta', 'Meta', 5], ['tiktok', 'TikTok', 20], ['google-ads', 'Google Ads', 40]] as const) {
    entry(at(58, 10, minute), 'owner', 'connection.connected', `Connected ${name}`, { type: 'provider', id: provider });
    change(at(58, 10, minute + 3), 'owner', 'POST', `/integrations/${provider}/configure`);
  }
  if (subjects.gateway?.provider === 'PAYMOB') change(subjects.gateway.createdAt, 'owner', 'PUT', '/integrations/payment-gateways/paymob/api-key', { apiKey: 'saved' });
  change(at(57, 12), 'owner', 'PATCH', '/billing/plan', { plan: 'PRO' });
  entry(at(57, 12, 6), null, 'billing.subscription_updated', 'Shopify subscription is now pro, active', { type: 'subscription', id: null }, { plan: 'PRO', status: 'ACTIVE' });
  change(at(56, 9), 'owner', 'POST', '/team/invitations', { role: 'ADMIN' });
  if (subjects.courier) {
    const connected = subjects.courier.createdAt;
    const after = (minutes: number) => new Date(connected.getTime() + minutes * 60_000);
    change(connected, 'admin', 'POST', '/integrations/bosta/connect');
    change(after(8), 'admin', 'PUT', '/integrations/bosta/fees', { vat: 'ON_TOP' });
    change(after(15), 'admin', 'PUT', '/costs/shipping/setting', { source: 'COURIER' });
  }
  change(at(50, 14), 'admin', 'PUT', '/costs/payment-fees/rules');
  change(at(49, 14), 'admin', 'POST', '/costs/salaries');
  change(at(48, 10), 'owner', 'PUT', '/business-brain/goals');
  change(at(35, 16), 'owner', 'PUT', '/business-brain/rules');
  change(at(26, 13), 'owner', 'POST', '/team/invitations', { role: 'VIEWER' });
  change(at(22, 15), 'admin', 'PUT', '/costs/cogs-overrides');
  change(at(21, 9), 'owner', 'PUT', '/urgent-alerts/settings');
  change(at(20, 17), 'admin', 'POST', '/costs/stock-losses');
  change(at(18, 10), 'owner', 'DELETE', `/ai-connections/${id('ai-connection:old')}`);
  change(at(9, 11), 'admin', 'POST', '/inventory/purchases', { status: 'ORDERED' });
  if (subjects.courier) change(at(9, 12), 'admin', 'PUT', '/business-performance/who-owes-what/paid-up-to', { party: 'bosta', paidUpTo: day(9) });
  change(at(6, 10), 'admin', 'POST', '/costs/expenses');
  if (subjects.courier) change(at(4, 13), 'admin', 'POST', `/shipments/${id('shipment:linked-by-hand')}/link`);
  for (const link of subjects.links) {
    change(link.createdAt, 'owner', 'POST', '/report-links');
    if (link.revokedAt) change(link.revokedAt, 'owner', 'POST', `/report-links/${link.id}/revoke`);
  }
  // The same days as the closing itself (demo-dataset-steps.ts).
  const lastDay = addDateDays(`${today.slice(0, 7)}-01`, -1);
  const month = lastDay.slice(0, 7);
  const closed = (days: number, minute: number) => new Date(Math.min(now.getTime() - (10 - minute) * 1000, Date.parse(`${addDateDays(lastDay, days)}T15:00:00Z`)));
  change(closed(2, 0), 'owner', 'POST', '/business-performance/profit-and-loss/closing', { month });
  change(closed(3, 1), 'owner', 'POST', '/business-performance/profit-and-loss/closing/reopen', { month });
  change(closed(4, 2), 'owner', 'POST', '/business-performance/profit-and-loss/closing', { month });

  // --- Alerts ---
  const nothing = { spendToday: null, funds: null, refusals: null, guardrails: null };
  type Alert = Parameters<typeof seedDemoRecords>[1]['alerts'][number];
  const alerts: Alert[] = [];
  const raise = (when: Date, ago: number, input: Partial<UrgentAlertInput>, state: Pick<Alert, 'status' | 'sentAt'>) => {
    for (const alert of evaluateUrgentAlerts({ day: day(ago), week: day(ago), ...nothing, ...input })) alerts.push({ id: id(`alert:${alerts.length}`), storeId, ...alert, createdAt: when, ...state });
  };
  const sent = (when: Date) => ({ status: 'SENT' as const, sentAt: new Date(when.getTime() + 60_000) });
  /** The campaign without orders, after part of its day was spent. One order may cost a little under half of that. */
  const failing = async (ago: number, part: number) => {
    const spend = Math.round((await subjects.failingSpend(day(ago))) * part * 100) / 100;
    return subjects.failing && spend > 0
      ? { spendToday: { date: day(ago), currency: currencyCode, totalSpend: spend, withoutOrders: [{ ...subjects.failing, spend, breakEvenCpa: spend / 2.4 }] } as unknown as UrgentAlertInput['spendToday'] }
      : {};
  };
  raise(at(12, 23, 10), 12, await failing(12, 0.9), { status: 'EXPIRED' });
  raise(at(6, 16), 6, await failing(6, 0.7), sent(at(6, 16)));
  if (subjects.tiktok) {
    const spends = await Promise.all([4, 5, 6, 7, 8, 9, 10].map((ago) => subjects.tiktokSpend(day(ago))));
    const averageDailySpend = Math.round((spends.reduce((a, b) => a + b, 0) / spends.length) * 100) / 100;
    if (averageDailySpend > 0)
      raise(at(3, 11), 3, { funds: [{ ...subjects.tiktok, name: subjects.tiktok.name, provider: 'TIKTOK', status: 'LOW', remaining: Math.round(averageDailySpend * 60) / 100, averageDailySpend, daysLeft: 0.6 } as unknown as NonNullable<UrgentAlertInput['funds']>[number]] }, sent(at(3, 11)));
  }
  if (subjects.courier) raise(at(1, 18), 1, { refusals: { courierConnected: true, today: 5, dailyAverage: 1.4, averageOverDays: 28 } }, sent(at(1, 18)));
  // Raised a moment ago: the next hourly check sends it.
  raise(new Date(now.getTime() - 5 * 60_000), 0, await failing(1, 0.8), { status: 'PENDING' });

  await seedDemoRecords(storeId, { memories, audit, alerts });
}
