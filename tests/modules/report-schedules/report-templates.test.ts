import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { REPORT_TEMPLATES } from '../../../src/modules/report-schedules/report-templates.js';
import { ReportScheduleService } from '../../../src/modules/report-schedules/report-schedule.service.js';

const NOW = new Date('2026-03-16T06:00:00Z'); // Monday 08:00 in Cairo
const RID = '11111111-1111-4111-8111-111111111111';
const snapshot = { title: 'Money summary', period: { from: '2026-03-15', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'none', missing: [], content: { commerce: { revenue: 100 } } };

function setup(courier = false, profitAndLoss = true) {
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
    profitAndLossOn: vi.fn(async () => profitAndLoss),
  };
  return { service: new ReportScheduleService(repository as never, () => NOW, deps as never), repository, deps, sent, created };
}

describe('report templates (AHM-294)', () => {
  it('lists the six templates and marks the courier one unavailable without a courier', async () => {
    const { service } = setup(false);
    const { templates } = await service.templates('store');
    expect(templates.map((t) => t.key)).toEqual(['DAILY_BRIEF', 'WEEKLY_REVIEW', 'MONTHLY_REVIEW', 'MORNING_PROFIT_BRIEF', 'WEEKLY_REFUSAL_WATCH', 'MONTHLY_PROFIT_AND_LOSS']);
    expect(templates.filter((t) => t.key.endsWith('_REVIEW')).every((t) => t.available)).toBe(true);
    expect(templates.find((t) => t.key === 'WEEKLY_REFUSAL_WATCH')).toMatchObject({ available: false, unavailableReason: 'Needs a courier' });
    expect(templates.find((t) => t.key === 'MORNING_PROFIT_BRIEF')).toMatchObject({ available: true, unavailableReason: null });
    expect((await setup(true).service.templates('store')).templates.every((t) => t.available)).toBe(true);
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

  it('a profit and loss can only be scheduled monthly', async () => {
    const input = { reportType: 'PROFIT_AND_LOSS', sendTime: '09:00', format: 'EMAIL_PDF' as const, memberUserIds: ['u1'], externalEmails: [] };
    await expect(setup().service.create('store', 'u1', { ...input, frequency: 'WEEKLY', weekday: 1 })).rejects.toMatchObject({ code: 'REPORT_SCHEDULE_INVALID' });
    await expect(setup().service.create('store', 'u1', { ...input, frequency: 'MONTHLY', dayOfMonth: 1 })).resolves.toMatchObject({ reportType: 'PROFIT_AND_LOSS' });
  });
});
