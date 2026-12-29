import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { REPORT_TEMPLATES } from '../../../src/modules/report-schedules/report-templates.js';
import { ReportScheduleService } from '../../../src/modules/report-schedules/report-schedule.service.js';

const NOW = new Date('2026-03-16T06:00:00Z'); // Monday 08:00 in Cairo
const RID = '11111111-1111-4111-8111-111111111111';
const snapshot = { title: 'Money summary', period: { from: '2026-03-15', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'none', missing: [], content: { commerce: { revenue: 100 } } };

function setup(courier = false, profitAndLoss = true, ads = true) {
  const created: any[] = [];
  const repository = {
    storeInfo: vi.fn(async () => ({ ianaTimezone: 'Africa/Cairo' })),
    count: vi.fn(async () => 0),
    members: vi.fn(async (_storeId: string, ids?: string[]) => [{ userId: 'u1', role: 'OWNER', user: { email: 'me@example.com', name: 'Me' } }].filter((m) => !ids || ids.includes(m.userId))),
    create: vi.fn(async (_s: string, _u: string, data: any, recipients: any[]) => {
      created.push({ data, recipients });
      return { id: 's1', ...data, sendHour: data.sendHour, sendMinute: data.sendMinute, store: { ianaTimezone: 'Africa/Cairo' }, recipients: recipients.map((r, i) => ({ id: `r${i}`, userId: r.userId ?? null, email: r.email ?? null, unsubscribedAt: null })), lastRunAt: null, lastResult: null, lastError: null, lastReportId: null };
    }),
  };
  const sent: any[] = [];
  const deps = {
    reports: { create: vi.fn(async () => ({ id: RID })), get: vi.fn(async () => snapshot) },
    pdf: vi.fn(async () => ({ filename: 'r.pdf', body: Buffer.from('%PDF') })),
    links: { create: vi.fn(async () => ({ id: 'l1', url: 'https://app.example/shared/reports/tok' })) },
    send: vi.fn(async (mail: any) => { sent.push(mail); }),
    courierConnected: vi.fn(async () => courier),
    adsConnected: vi.fn(async () => ads),
    profitAndLossOn: vi.fn(async () => profitAndLoss),
  };
  return { service: new ReportScheduleService(repository as never, () => NOW, deps as never), repository, deps, sent, created };
}

describe('report templates (AHM-294)', () => {
  it('lists the templates by heading and marks the courier one unavailable without a courier', async () => {
    const { service } = setup(false);
    const { templates } = await service.templates('store');
    expect(templates.map((t) => t.key)).toEqual(['DAILY_BRIEF', 'WEEKLY_REVIEW', 'MONTHLY_REVIEW', 'MORNING_PROFIT_BRIEF', 'MONTHLY_PROFIT_AND_LOSS', 'MONTH_END_PACK', 'ADS_REPORT', 'STOCK_REPORT', 'PRODUCT_REPORT', 'CUSTOMER_REPORT', 'WEEKLY_REFUSAL_WATCH']);
    expect(templates.filter((t) => t.key.endsWith('_REVIEW')).every((t) => t.available)).toBe(true);
    expect(templates.find((t) => t.key === 'WEEKLY_REFUSAL_WATCH')).toMatchObject({ available: false, unavailableReason: 'Needs a courier' });
    expect(templates.find((t) => t.key === 'MORNING_PROFIT_BRIEF')).toMatchObject({ available: true, unavailableReason: null });
    expect((await setup(true).service.templates('store')).templates.every((t) => t.available)).toBe(true);
  });

  it('every template makes a schedule its report type accepts', async () => {
    for (const { key } of REPORT_TEMPLATES) await expect(setup(true).service.turnOnTemplate('store', 'u1', key), key).resolves.toMatchObject({ id: 's1' });
  });

  it('the ads report needs an ad account, the month-end pack the profit and loss', async () => {
    const { service, repository } = setup(true, false, false);
    const { templates } = await service.templates('store');
    expect(templates.filter((t) => !t.available).map((t) => [t.key, t.unavailableReason])).toEqual([['MONTH_END_PACK', 'Needs the profit and loss'], ['ADS_REPORT', 'Needs an ad account']]);
    await expect(service.turnOnTemplate('store', 'u1', 'ADS_REPORT')).rejects.toMatchObject({ code: 'REPORT_TEMPLATE_NEEDS_ADS' });
    await expect(service.sendSample('store', 'u1', 'MONTH_END_PACK')).rejects.toMatchObject({ code: 'REPORT_TEMPLATE_NEEDS_PROFIT_AND_LOSS' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('cannot turn on the courier template without a courier', async () => {
    const { service, repository } = setup(false);
    await expect(service.turnOnTemplate('store', 'u1', 'WEEKLY_REFUSAL_WATCH')).rejects.toMatchObject({ code: 'REPORT_TEMPLATE_NEEDS_COURIER' });
    expect(repository.create).not.toHaveBeenCalled();
    await expect(service.turnOnTemplate('store', 'u1', 'NOPE')).rejects.toMatchObject({ code: 'REPORT_TEMPLATE_NOT_FOUND' });
  });

  it('a schedule made from a template is an ordinary schedule through the same path as a hand-made one', async () => {
    const template = REPORT_TEMPLATES.find((t) => t.key === 'MORNING_PROFIT_BRIEF')!;
    const fromTemplate = setup();
    await fromTemplate.service.turnOnTemplate('store', 'u1', template.key);
    const byHand = setup();
    await byHand.service.create('store', 'u1', { reportType: template.reportType, frequency: template.frequency, weekday: template.weekday, dayOfMonth: template.dayOfMonth, sendTime: template.sendTime, format: template.format, memberUserIds: ['u1'], externalEmails: [] });
    expect(fromTemplate.created).toEqual(byHand.created);
    expect(fromTemplate.created[0].data).toMatchObject({ reportType: 'MONEY_SUMMARY', frequency: 'DAILY', sendHour: 9, sendMinute: 0, enabled: true });
  });

  it('a sample goes only to the signed-in user and touches no schedule', async () => {
    const { service, sent, repository } = setup();
    expect(await service.sendSample('store', 'u1', 'MORNING_PROFIT_BRIEF')).toMatchObject({ sent: true, period: { from: '2026-03-15', to: '2026-03-15' } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'me@example.com' });
    expect(sent[0].subject).toMatch(/^Sample: /);
    expect(sent[0].headers).toBeUndefined();
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('a sample for someone outside the store is refused and nothing is sent', async () => {
    const { service, sent } = setup();
    await expect(service.sendSample('store', 'stranger', 'MORNING_PROFIT_BRIEF')).rejects.toBeInstanceOf(AppError);
    expect(sent).toHaveLength(0);
  });

  it('the monthly template attaches a PDF', async () => {
    const { service, sent } = setup();
    await service.sendSample('store', 'u1', 'MONTHLY_PROFIT_AND_LOSS');
    expect(sent[0].attachments?.[0]).toMatchObject({ filename: 'r.pdf' });
  });

  it('the monthly template is the profit and loss, or the money summary for a store that has it switched off', async () => {
    for (const [on, reportType] of [[true, 'PROFIT_AND_LOSS'], [false, 'MONEY_SUMMARY']] as const) {
      const { service, created, deps } = setup(false, on);
      expect((await service.templates('store')).templates.find((t) => t.key === 'MONTHLY_PROFIT_AND_LOSS')).toMatchObject({ reportType });
      await service.turnOnTemplate('store', 'u1', 'MONTHLY_PROFIT_AND_LOSS');
      expect(created[0].data).toMatchObject({ reportType, frequency: 'MONTHLY', dayOfMonth: 1 });
      await service.sendSample('store', 'u1', 'MONTHLY_PROFIT_AND_LOSS');
      expect(deps.reports.create).toHaveBeenCalledWith('store', 'u1', { type: reportType, from: '2026-02-01', to: '2026-02-28' });
    }
  });

  it.each(['PROFIT_AND_LOSS', 'MONTH_END_PACK'])('a %s can only be scheduled monthly', async (reportType) => {
    const input = { reportType, sendTime: '09:00', format: 'EMAIL_PDF' as const, memberUserIds: ['u1'], externalEmails: [] };
    await expect(setup().service.create('store', 'u1', { ...input, frequency: 'WEEKLY', weekday: 1 })).rejects.toMatchObject({ code: 'REPORT_SCHEDULE_INVALID' });
    await expect(setup().service.create('store', 'u1', { ...input, frequency: 'MONTHLY', dayOfMonth: 1 })).resolves.toMatchObject({ reportType });
  });
});

describe('the report email in Settings', () => {
  /** A repository that keeps its rows, so a second save can find the first. */
  function store() {
    const { service, repository } = setup();
    const rows: any[] = [];
    const shape = (id: string, data: any, recipients: any[], before: any[] = []) => ({
      id, ...data, store: { ianaTimezone: 'Africa/Cairo' }, lastRunAt: null, lastResult: null, lastError: null, lastReportId: null,
      recipients: recipients.map((r, i) => before.find((b) => (r.email ? b.email === r.email : b.userId === r.userId)) ?? { id: `${id}-${i}`, userId: r.userId ?? null, email: r.email ?? null, unsubscribedAt: null }),
    });
    Object.assign(repository, {
      list: vi.fn(async () => rows),
      find: vi.fn(async (_s: string, id: string) => rows.find((r) => r.id === id) ?? null),
      create: vi.fn(async (_s: string, _u: string, data: any, recipients: any[]) => { const row = shape(`s${rows.length + 1}`, data, recipients); rows.push(row); return row; }),
      update: vi.fn(async (id: string, data: any, recipients: any[]) => { const i = rows.findIndex((r) => r.id === id); rows[i] = shape(id, { ...rows[i], ...data }, recipients, rows[i].recipients); return rows[i]; }),
    });
    return { service, rows };
  }

  it('is empty and off before anything is saved', async () => {
    expect(await store().service.emails('store')).toEqual({ canSend: expect.any(Boolean), emails: [], unsubscribed: [], weekly: { on: false, scheduleId: null, nextSendAt: null, lastResult: null }, monthly: { on: false, scheduleId: null, nextSendAt: null, lastResult: null } });
  });

  it('turns on the weekly and monthly review for the address, and pauses one without losing it', async () => {
    const { service, rows } = store();
    const first = await service.setEmails('store', 'u1', { emails: ['Boss@Shop.com', 'boss@shop.com'], weekly: true, monthly: true });
    expect(first).toMatchObject({ emails: ['boss@shop.com'], weekly: { on: true }, monthly: { on: true } });
    expect(first.weekly.nextSendAt!.toISOString()).toBe('2026-03-22T02:00:00.000Z'); // Sunday 04:00 in Cairo
    expect(first.monthly.nextSendAt!.toISOString()).toBe('2026-04-01T02:00:00.000Z');
    expect(rows.map((r) => [r.reportType, r.format])).toEqual([['WEEKLY_REVIEW', 'EMAIL_LINK'], ['MONTHLY_REVIEW', 'EMAIL_LINK']]);

    const second = await service.setEmails('store', 'u1', { emails: ['new@shop.com'], weekly: false, monthly: true });
    expect(rows).toHaveLength(2);
    expect(second).toMatchObject({ emails: ['new@shop.com'], weekly: { on: false, nextSendAt: null }, monthly: { on: true } });
  });

  it('makes no schedule for a switch that is off', async () => {
    const { service, rows } = store();
    await service.setEmails('store', 'u1', { emails: ['boss@shop.com'], weekly: true, monthly: false });
    expect(rows.map((r) => r.reportType)).toEqual(['WEEKLY_REVIEW']);
  });

  it('saves the address of a team member as that member', async () => {
    const { service, rows } = store();
    expect((await service.setEmails('store', 'u1', { emails: ['ME@example.com'], weekly: true, monthly: false })).emails).toEqual(['me@example.com']);
    expect(rows[0].recipients).toMatchObject([{ userId: 'u1', email: null }]);
  });

  it('does not start sending again to someone who unsubscribed', async () => {
    const { service, rows } = store();
    await service.setEmails('store', 'u1', { emails: ['boss@shop.com'], weekly: true, monthly: false });
    rows[0].recipients[0].unsubscribedAt = NOW;
    expect(await service.setEmails('store', 'u1', { emails: ['boss@shop.com', 'b@shop.com'], weekly: true, monthly: false })).toMatchObject({ emails: ['b@shop.com'], unsubscribed: ['boss@shop.com'] });
  });
});
