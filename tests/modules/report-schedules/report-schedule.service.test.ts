import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../src/errors/app-error.js';
import { parseUnsubscribeToken, ReportScheduleService, unsubscribeToken } from '../../../src/modules/report-schedules/report-schedule.service.js';

const NOW = new Date('2026-03-16T06:00:00Z'); // Monday 08:00 in Cairo (UTC+2)
const RID = '11111111-1111-4111-8111-111111111111';
const snapshot = (completeness = 'COMPLETE') => ({ title: 'Weekly business review', period: { from: '2026-03-09', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness, courierMode: 'none', missing: completeness === 'COMPLETE' ? [] : [{ section: 'courierOutcomes', reason: 'Courier is not connected.' }], content: { commerce: { revenue: 100 } } });

function schedule(over: Record<string, unknown> = {}) {
  return {
    id: 's1', storeId: 'store', reportType: 'WEEKLY_BUSINESS_REVIEW', frequency: 'WEEKLY', weekday: 1, dayOfMonth: null, sendHour: 8, sendMinute: 0, format: 'EMAIL_PDF', enabled: true, nextSendAt: NOW,
    lastRunAt: null, lastResult: null, lastError: null, lastReportId: null, createdByUserId: null, createdAt: NOW, store: { ianaTimezone: 'Africa/Cairo', name: 'S' },
    recipients: [
      { id: 'r-member', userId: 'u1', email: null, unsubscribedAt: null },
      { id: 'r-ext', userId: null, email: 'agency@example.com', unsubscribedAt: null },
      { id: 'r-gone', userId: null, email: 'unsub@example.com', unsubscribedAt: NOW },
    ], ...over,
  };
}

function setup(options: { attempts?: number; delivered?: string[]; format?: string; sendFails?: (to: string) => boolean; createError?: AppError; completeness?: string } = {}) {
  const sched = schedule({ format: options.format ?? 'EMAIL_PDF' });
  const claimed = { id: 'd1', scheduleId: 's1', dueAt: NOW, attempts: options.attempts ?? 1, delivered: options.delivered ?? [], reportId: null as string | null, schedule: sched };
  const queue: typeof claimed[] = [claimed];
  const repository = {
    enqueueDue: vi.fn(async () => 0),
    claimDelivery: vi.fn(async () => queue.shift() ?? null),
    members: vi.fn(async () => [{ userId: 'u1', role: 'OWNER', user: { email: 'owner@example.com', name: 'Owner' } }, { userId: 'u9', role: 'MEMBER', user: { email: 'x@example.com', name: null } }]),
    finish: vi.fn(async () => undefined),
    retryLater: vi.fn(async () => undefined),
  };
  const sent: Array<Record<string, any>> = [];
  const deps = {
    reports: {
      create: vi.fn(async () => { if (options.createError) throw options.createError; return { id: RID }; }),
      get: vi.fn(async () => snapshot(options.completeness)),
    },
    pdf: vi.fn(async () => ({ filename: 'r.pdf', body: Buffer.from('%PDF-1.4') })),
    links: { create: vi.fn(async () => ({ id: 'l1', url: 'https://app.example/shared/reports/tok' })) },
    send: vi.fn(async (mail: Record<string, any>) => { if (options.sendFails?.(mail.to)) throw new AppError('Email delivery failed', 502, 'EMAIL_DELIVERY_FAILED'); sent.push(mail); }),
  };
  const service = new ReportScheduleService(repository as never, () => NOW, deps as never);
  return { service, repository, deps, sent, claimed };
}

describe('sending a scheduled report', () => {
  it('sends to members and outside addresses, skips people who unsubscribed, and records SENT', async () => {
    const { service, repository, sent } = setup();
    await service.processDue();
    expect(sent.map((m) => m.to).sort()).toEqual(['agency@example.com', 'owner@example.com']);
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'SENT', lastError: null, reportId: RID, periodFrom: '2026-03-09', periodTo: '2026-03-15', delivered: ['r-member', 'r-ext'] }));
  });
  it('never sends a report to a member who is a Viewer now: they may not see money', async () => {
    const { service, repository, sent } = setup();
    repository.members.mockResolvedValue([{ userId: 'u1', role: 'VIEWER', user: { email: 'owner@example.com', name: 'Owner' } }]);
    await service.processDue();
    expect(sent.map((m) => m.to)).toEqual(['agency@example.com']);
  });
  it('attaches the PDF, and gives outside recipients a one-click unsubscribe but members none', async () => {
    const { service, sent } = setup();
    await service.processDue();
    const member = sent.find((m) => m.to === 'owner@example.com')!;
    const external = sent.find((m) => m.to === 'agency@example.com')!;
    expect(member.attachments?.[0]).toMatchObject({ filename: 'r.pdf', content: Buffer.from('%PDF-1.4').toString('base64') });
    expect(member.headers).toBeUndefined();
    expect(member.html).not.toContain('Unsubscribe');
    expect(external.headers['List-Unsubscribe']).toMatch(/^<https?:\/\/.+\/v1\/public\/report-schedules\/unsubscribe\/r-ext\./);
    expect(external.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(external.html).toContain('Unsubscribe');
    expect(member.idempotencyKey).toBe('metrico-report/d1/r-member');
  });
  it('leaves what the store keeps for itself out of the email and the PDF of an outside recipient', async () => {
    const { service, sent, deps } = setup();
    const review = { currency: 'USD', headline: [], why: [], topProducts: [], watchlist: [], actions: [{ title: 'Cut the budget of Catalog sales' }], decisions: [{ title: 'Raised the price' }] };
    const report = await deps.reports.get('store', RID);
    deps.reports.get.mockResolvedValue({ ...report, content: { review } } as never);
    await service.processDue();
    const [member, external] = ['owner@example.com', 'agency@example.com'].map((to) => sent.find((m) => m.to === to)!);
    expect(member!.text).toContain('Cut the budget of Catalog sales');
    for (const part of [external!.text, external!.html]) expect(part).not.toMatch(/Cut the budget|What to do next|Raised the price/);
    expect(deps.pdf.mock.calls).toEqual([['store', RID, false], ['store', RID, true]]);
  });
  it('the link format sends a public link instead of an attachment', async () => {
    const { service, sent, deps, repository } = setup({ format: 'EMAIL_LINK' });
    await service.processDue();
    expect(deps.pdf).not.toHaveBeenCalled();
    expect(sent[0]!.attachments).toBeUndefined();
    expect(sent[0]!.text).toContain('https://app.example/shared/reports/tok');
    expect(deps.links.create).toHaveBeenCalledWith('store', null, { reportId: RID, expiresInDays: 30 });
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ linkId: 'l1' }));
  });
  it('a partial report is still sent, says Partial with what is missing, and is recorded as SENT_PARTIAL', async () => {
    const { service, repository, sent } = setup({ completeness: 'PARTIAL' });
    await service.processDue();
    expect(sent[0]!.subject.startsWith('Partial: ')).toBe(true);
    expect(sent[0]!.text).toContain('Courier outcomes: Courier is not connected.');
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'SENT_PARTIAL' }));
  });
  it('reuses an existing snapshot of that period instead of making a second one', async () => {
    const { service, deps, repository } = setup({ createError: new AppError('exists', 409, 'REPORT_ALREADY_EXISTS', { reportId: 'existing-id' }) });
    await service.processDue();
    expect(deps.reports.get).toHaveBeenCalledWith('store', 'existing-id');
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'SENT', reportId: 'existing-id' }));
  });
});

describe('a blocked report', () => {
  it('sends nothing to recipients, tells the owner why, and records SKIPPED_BLOCKED', async () => {
    const blocked = new AppError('blocked', 409, 'REPORT_BLOCKED', { missing: [{ section: 'commerce', reason: 'Shopify is not connected.' }] });
    const { service, repository, sent } = setup({ createError: blocked });
    await service.processDue();
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com']);
    expect(sent[0]!.subject).toContain('skipped');
    expect(sent[0]!.text).toContain('Shopify is not connected.');
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'SKIPPED_BLOCKED', lastError: 'Shopify is not connected.', reportId: null }));
    expect(repository.retryLater).not.toHaveBeenCalled();
  });
});

describe('failures and retries', () => {
  it('a failed send is retried later with backoff and keeps who already got it, so nobody gets two', async () => {
    const { service, repository, sent } = setup({ sendFails: (to) => to === 'agency@example.com' });
    await service.processDue();
    expect(sent.map((m) => m.to)).toEqual(['owner@example.com']);
    expect(repository.finish).not.toHaveBeenCalled();
    expect(repository.retryLater).toHaveBeenCalledWith('d1', expect.objectContaining({ nextAttemptAt: new Date(NOW.getTime() + 5 * 60_000), delivered: ['r-member'], reportId: RID }));

    const retry = setup({ attempts: 2, delivered: ['r-member'] });
    await retry.service.processDue();
    expect(retry.sent.map((m) => m.to)).toEqual(['agency@example.com']);
    expect(retry.repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'SENT', delivered: ['r-member', 'r-ext'] }));
  });
  it('the backoff grows with the attempt number', async () => {
    const { service, repository } = setup({ attempts: 3, sendFails: () => true });
    await service.processDue();
    expect(repository.retryLater).toHaveBeenCalledWith('d1', expect.objectContaining({ nextAttemptAt: new Date(NOW.getTime() + 20 * 60_000) }));
  });
  it('after the last attempt the delivery is FAILED with the reason, not retried again', async () => {
    const { service, repository } = setup({ attempts: 5, sendFails: () => true });
    await service.processDue();
    expect(repository.retryLater).not.toHaveBeenCalled();
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'FAILED', lastError: expect.stringContaining('could not be sent') }));
  });
  it('the error text never contains a recipient address', async () => {
    const { service, repository } = setup({ attempts: 5, sendFails: () => true });
    await service.processDue();
    expect(JSON.stringify((repository.finish.mock.calls[0] as unknown[])[3])).not.toContain('@example.com');
  });
  it('no active recipients is a failure that says so', async () => {
    const { service, repository, claimed } = setup({ attempts: 5 });
    claimed.schedule.recipients = [{ id: 'r-gone', userId: null, email: 'unsub@example.com', unsubscribedAt: NOW }];
    await service.processDue();
    expect(repository.finish).toHaveBeenCalledWith('d1', 's1', NOW, expect.objectContaining({ result: 'FAILED', lastError: expect.stringContaining('Nobody on the list can be sent this report') }));
  });
});

describe('unsubscribe tokens', () => {
  it('are derived, verify, and cannot be forged or reused for another recipient', () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const token = unsubscribeToken(id);
    expect(parseUnsubscribeToken(token)).toBe(id);
    expect(parseUnsubscribeToken(token.slice(0, -2) + 'xx')).toBeNull();
    expect(parseUnsubscribeToken(`${'33333333-3333-4333-8333-333333333333'}.${token.split('.')[1]}`)).toBeNull();
    expect(parseUnsubscribeToken('garbage')).toBeNull();
    expect(parseUnsubscribeToken(`${token}.extra`)).toBeNull();
  });
  it('unsubscribe only works for outside recipients and answers the same 404 for anything else', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const repository = { recipient: vi.fn(async () => ({ id, email: 'a@example.com', unsubscribedAt: null })), unsubscribe: vi.fn(async () => undefined) };
    const service = new ReportScheduleService(repository as never, () => NOW, {} as never);
    await expect(service.unsubscribe(unsubscribeToken(id))).resolves.toEqual({ unsubscribed: true });
    expect(repository.unsubscribe).toHaveBeenCalledWith(id, NOW);
    repository.recipient.mockResolvedValueOnce({ id, email: null, unsubscribedAt: null } as never);
    await expect(service.unsubscribe(unsubscribeToken(id))).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.unsubscribe('bad')).rejects.toMatchObject({ statusCode: 404 });
  });
});
