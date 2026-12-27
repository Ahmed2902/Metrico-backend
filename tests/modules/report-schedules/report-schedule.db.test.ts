import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../src/lib/prisma.js';
import { ReportScheduleService, unsubscribeToken } from '../../../src/modules/report-schedules/report-schedule.service.js';

const describeDatabase = process.env.RUN_DB_TESTS === 'true' ? describe : describe.skip;
const storeIds: string[] = [];
const userIds: string[] = [];

afterEach(async () => {
  for (const id of storeIds.splice(0)) await prisma.store.delete({ where: { id } });
  for (const id of userIds.splice(0)) await prisma.user.delete({ where: { id } });
});

async function setup() {
  const unique = randomUUID();
  const store = await prisma.store.create({ data: { shopifyShopId: `gid://shopify/Shop/${unique}`, name: 'Sched', myshopifyDomain: `sc-${unique}.myshopify.com`, currencyCode: 'EGP', ianaTimezone: 'Africa/Cairo' } });
  storeIds.push(store.id);
  const owner = await prisma.user.create({ data: { email: `owner-${unique}@example.com` } as never });
  const member = await prisma.user.create({ data: { email: `member-${unique}@example.com` } as never });
  userIds.push(owner.id, member.id);
  await prisma.storeMembership.create({ data: { storeId: store.id, userId: owner.id, role: 'OWNER' } });
  await prisma.storeMembership.create({ data: { storeId: store.id, userId: member.id, role: 'ANALYST' } });
  return { storeId: store.id, ownerId: owner.id, memberId: member.id };
}

function harness(clock: { now: Date }, fail: () => boolean = () => false) {
  const sent: Array<Record<string, any>> = [];
  const deps = {
    reports: {
      create: vi.fn(async () => ({ id: '33333333-3333-4333-8333-333333333333' })),
      get: vi.fn(async () => ({ title: 'Weekly business review', period: { from: '2026-03-09', to: '2026-03-15', timezone: 'Africa/Cairo' }, version: 1, completeness: 'COMPLETE', courierMode: 'none', missing: [], content: { commerce: { revenue: 100 } } })),
    },
    pdf: vi.fn(async () => ({ filename: 'r.pdf', body: Buffer.from('%PDF-1.4') })),
    links: { create: vi.fn() },
    send: vi.fn(async (mail: Record<string, any>) => { if (fail()) throw new Error('provider down'); sent.push(mail); }),
  };
  return { service: new ReportScheduleService(undefined, () => clock.now, deps as never), sent, deps };
}
const input = (over: Record<string, unknown> = {}) => ({ reportType: 'WEEKLY_BUSINESS_REVIEW', frequency: 'WEEKLY' as const, weekday: 1, sendTime: '08:00', format: 'EMAIL_PDF' as const, memberUserIds: [] as string[], externalEmails: ['agency@example.com'], ...over });

describeDatabase('scheduled report delivery with a real database (AHM-219)', () => {
  it('creates a schedule whose next send is the store-local time, and rejects members of another store', async () => {
    const a = await setup();
    const b = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service } = harness(clock);
    const created = await service.create(a.storeId, a.ownerId, input({ memberUserIds: [a.memberId] }));
    expect(created).toMatchObject({ sendTime: '08:00', timezone: 'Africa/Cairo', enabled: true, nextSendAt: new Date('2026-03-16T06:00:00Z'), lastResult: null });
    expect(created.recipients.map((r) => r.kind).sort()).toEqual(['EXTERNAL', 'MEMBER']);
    await expect(service.create(a.storeId, a.ownerId, input({ memberUserIds: [b.memberId] }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.create(a.storeId, a.ownerId, input({ memberUserIds: [], externalEmails: [] }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.create(a.storeId, a.ownerId, input({ sendTime: '25:00' }))).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.create(a.storeId, a.ownerId, input({ weekday: null }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('refuses a Viewer as a recipient, and still lets a schedule be changed when someone on it became one', async () => {
    const { storeId, ownerId, memberId } = await setup();
    const { service } = harness({ now: new Date('2026-03-12T10:00:00Z') });
    const created = await service.create(storeId, ownerId, input({ memberUserIds: [memberId] }));
    await prisma.storeMembership.updateMany({ where: { storeId, userId: memberId }, data: { role: 'VIEWER' } });
    await expect(service.create(storeId, ownerId, input({ memberUserIds: [memberId] }))).rejects.toMatchObject({ code: 'REPORT_SCHEDULE_VIEWER_RECIPIENT' });
    expect(await service.update(storeId, created.id, { sendTime: '09:00', memberUserIds: [memberId] })).toMatchObject({ sendTime: '09:00' });
  });

  it('refuses the address of a Viewer typed as an outside one, and never sends to it when it is already there', async () => {
    const { storeId, ownerId, memberId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const viewer = `Viewer-${randomUUID()}@example.com`;
    const created = await service.create(storeId, ownerId, input({ memberUserIds: [ownerId], externalEmails: [viewer] }));
    await prisma.user.update({ where: { id: memberId }, data: { email: viewer.toLowerCase() } });
    await prisma.storeMembership.updateMany({ where: { storeId, userId: memberId }, data: { role: 'VIEWER' } });
    await expect(service.create(storeId, ownerId, input({ externalEmails: [viewer] }))).rejects.toMatchObject({ code: 'REPORT_SCHEDULE_VIEWER_RECIPIENT' });
    // Already on the list: other changes go through, and nothing is sent to it.
    await service.update(storeId, created.id, { sendTime: '08:00', memberUserIds: [ownerId], externalEmails: [viewer] });
    clock.now = new Date('2026-03-16T06:00:05Z');
    await service.processDue();
    expect(sent.map((m) => m.to)).toEqual([expect.stringContaining('owner-')]);
  });

  it('saves the report emails in Settings when one on the list became a Viewer, and all or nothing when a Viewer is new', async () => {
    const { storeId, ownerId, memberId } = await setup();
    const { service } = harness({ now: new Date('2026-03-12T10:00:00Z') });
    const [owner, member] = await Promise.all([ownerId, memberId].map(async (id) => (await prisma.user.findUniqueOrThrow({ where: { id } })).email));
    await service.setEmails(storeId, ownerId, { emails: [owner!, member!], weekly: true, monthly: false });
    await prisma.storeMembership.updateMany({ where: { storeId, userId: memberId }, data: { role: 'VIEWER' } });
    await service.setEmails(storeId, ownerId, { emails: [owner!, member!], weekly: true, monthly: true });
    const on = async (type: string) => (await service.list(storeId)).schedules.find((s) => s.reportType === type)?.recipients.map((r) => r.userId).sort();
    const rows = (await service.list(storeId)).schedules;
    expect(rows.map((r) => r.recipients.length).sort()).toEqual([1, 2]);
    expect(await on(rows.find((r) => r.recipients.length === 1)!.reportType)).toEqual([ownerId]);

    const other = await setup();
    const viewer = (await prisma.user.findUniqueOrThrow({ where: { id: other.memberId } })).email;
    const [boss] = [(await prisma.user.findUniqueOrThrow({ where: { id: other.ownerId } })).email];
    await prisma.storeMembership.updateMany({ where: { storeId: other.storeId, userId: other.memberId }, data: { role: 'VIEWER' } });
    await expect(service.setEmails(other.storeId, other.ownerId, { emails: [boss, viewer], weekly: true, monthly: true })).rejects.toMatchObject({ code: 'REPORT_SCHEDULE_VIEWER_RECIPIENT' });
    expect((await service.list(other.storeId)).schedules).toHaveLength(0);
  });

  it('sends once at the due time, even if two workers run at the same moment, then moves to the next week', async () => {
    const { storeId, ownerId, memberId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const created = await service.create(storeId, ownerId, input({ memberUserIds: [memberId] }));
    await service.processDue();
    expect(sent).toHaveLength(0); // not due yet

    clock.now = new Date('2026-03-16T06:00:05Z');
    await Promise.all([service.processDue(), service.processDue()]);
    expect(sent).toHaveLength(2);
    expect(sent.map((m) => m.to)).toEqual(expect.arrayContaining(['agency@example.com', expect.stringContaining('member-')]));
    const after = await service.get(storeId, created.id);
    expect(after).toMatchObject({ lastResult: 'SENT', lastError: null, nextSendAt: new Date('2026-03-23T06:00:00Z') });
    expect((await service.history(storeId, created.id, 10)).deliveries).toHaveLength(1);

    // Running again changes nothing.
    await service.processDue();
    expect(sent).toHaveLength(2);
  });

  it('a schedule missed for weeks sends once and then continues from now, without replaying', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const created = await service.create(storeId, ownerId, input());
    clock.now = new Date('2026-04-20T12:00:00Z');
    await service.processDue();
    expect(sent).toHaveLength(1);
    expect((await service.get(storeId, created.id)).nextSendAt).toEqual(new Date('2026-04-27T05:00:00Z')); // Cairo is on summer time by then: 08:00 is 05:00Z
    expect((await service.history(storeId, created.id, 10)).deliveries).toHaveLength(1);
  });

  it('a send that keeps failing is retried with backoff and ends FAILED after the last attempt, shown on the schedule', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    let down = true;
    const { service, sent } = harness(clock, () => down);
    const created = await service.create(storeId, ownerId, input());
    clock.now = new Date('2026-03-16T06:00:01Z');
    await service.processDue();
    let history = (await service.history(storeId, created.id, 10)).deliveries;
    expect(history[0]).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect((await service.get(storeId, created.id)).lastResult).toBeNull();

    // Not yet: the first retry is five minutes later.
    clock.now = new Date('2026-03-16T06:03:00Z');
    await service.processDue();
    expect((await service.history(storeId, created.id, 10)).deliveries[0]!.attempts).toBe(1);

    for (const minutes of [6, 16, 36, 76]) {
      clock.now = new Date(new Date('2026-03-16T06:00:01Z').getTime() + minutes * 60_000);
      await service.processDue();
    }
    history = (await service.history(storeId, created.id, 10)).deliveries;
    expect(history[0]).toMatchObject({ status: 'DONE', result: 'FAILED', attempts: 5 });
    expect(await service.get(storeId, created.id)).toMatchObject({ lastResult: 'FAILED', lastError: expect.stringContaining('could not be sent') });
    expect(sent).toHaveLength(0);
    down = false;
  });

  it('a blocked report is skipped and the owner is told; recipients get nothing', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent, deps } = harness(clock);
    const { AppError } = await import('../../../src/errors/app-error.js');
    deps.reports.create.mockRejectedValue(new AppError('blocked', 409, 'REPORT_BLOCKED', { missing: [{ section: 'commerce', reason: 'Shopify has never synced.' }] }));
    const created = await service.create(storeId, ownerId, input());
    clock.now = new Date('2026-03-16T06:00:01Z');
    await service.processDue();
    expect(sent.map((m) => m.to)).toEqual([expect.stringContaining('owner-')]);
    expect(await service.get(storeId, created.id)).toMatchObject({ lastResult: 'SKIPPED_BLOCKED', lastError: 'Shopify has never synced.' });
  });

  it('an outside recipient who unsubscribes gets nothing more, and keeps that after the list is edited', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const created = await service.create(storeId, ownerId, input({ externalEmails: ['agency@example.com', 'other@example.com'] }));
    const agency = created.recipients.find((r) => r.email === 'agency@example.com')!;
    await expect(service.unsubscribe(unsubscribeToken(agency.id))).resolves.toEqual({ unsubscribed: true });
    await service.unsubscribe(unsubscribeToken(agency.id)); // repeating is harmless

    await service.update(storeId, created.id, { externalEmails: ['agency@example.com', 'other@example.com', 'third@example.com'] });
    const edited = await service.get(storeId, created.id);
    expect(edited.recipients.find((r) => r.email === 'agency@example.com')!.unsubscribed).toBe(true);

    clock.now = new Date('2026-03-16T06:00:01Z');
    await service.processDue();
    expect(sent.map((m) => m.to).sort()).toEqual(['other@example.com', 'third@example.com']);
  });

  it('pausing stops sends, changing the time recomputes the next send, and deleting removes everything including addresses', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const created = await service.create(storeId, ownerId, input());
    await service.update(storeId, created.id, { enabled: false });
    clock.now = new Date('2026-03-17T00:00:00Z');
    await service.processDue();
    expect(sent).toHaveLength(0);
    expect((await service.get(storeId, created.id)).nextSendAt).toBeNull();

    const moved = await service.update(storeId, created.id, { enabled: true, sendTime: '09:30', frequency: 'DAILY' });
    expect(moved).toMatchObject({ frequency: 'DAILY', weekday: null, sendTime: '09:30' });
    expect(moved.nextSendAt).toEqual(new Date('2026-03-17T07:30:00Z'));

    await service.remove(storeId, created.id);
    expect(await prisma.reportScheduleRecipient.count({ where: { scheduleId: created.id } })).toBe(0);
    await expect(service.get(storeId, created.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('send now queues an immediate delivery', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service, sent } = harness(clock);
    const created = await service.create(storeId, ownerId, input());
    await service.runNow(storeId, created.id);
    await service.processDue();
    expect(sent).toHaveLength(1);
  });

  it('wakes the worker for schedules and retries (the deadline function knows reportSchedules)', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date() };
    const { service } = harness(clock);
    await service.create(storeId, ownerId, input());
    const [row] = await prisma.$queryRaw<Array<{ at: Date | null }>>`SELECT metrico_next_work_deadline('reportSchedules') AS at`;
    expect(row!.at).not.toBeNull();
  });

  it('deleting the store removes its schedules, recipients and history', async () => {
    const { storeId, ownerId } = await setup();
    const clock = { now: new Date('2026-03-12T10:00:00Z') };
    const { service } = harness(clock);
    const created = await service.create(storeId, ownerId, input());
    await prisma.store.delete({ where: { id: storeId } });
    storeIds.pop();
    expect(await prisma.reportSchedule.count({ where: { id: created.id } })).toBe(0);
    expect(await prisma.reportScheduleRecipient.count({ where: { scheduleId: created.id } })).toBe(0);
  });
});
