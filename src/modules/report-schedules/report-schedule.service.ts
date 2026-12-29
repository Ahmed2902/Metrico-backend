import { createHmac, timingSafeEqual } from 'node:crypto';

import { env } from '../../config/env.js';
import { frontendUrl, reportUnsubscribeApiUrl } from '../../config/public-urls.js';
import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { sendEmail } from '../auth/index.js';
import { PROFIT_AND_LOSS_FLAG } from '../business-performance/index.js';
import { exportService } from '../exports/index.js';
import { featureFlagService } from '../feature-flags/index.js';
import { reportLinkService } from '../report-links/index.js';
import { isWholeMonthReport, REPORT_TYPES, reportService, withoutInternalParts } from '../reports/index.js';
import { courierModeService } from '../delivery/index.js';
import { canViewMoney, roleFromClaim } from '../stores/index.js';
import { findReportTemplate, REPORT_TEMPLATES, type ReportTemplate } from './report-templates.js';
import { ReportScheduleRepository, type ClaimedDelivery, type RecipientInput, type ScheduleRow } from './report-schedule.repository.js';
import { buildReportEmail, buildSkippedEmail, type EmailSnapshot } from './schedule-email.js';
import { MAX_ATTEMPTS, nextSendAfter, periodFor, retryDelayMs, type ScheduleTiming } from './schedule-time.js';

export const MAX_SCHEDULES_PER_STORE = 20;
export const MAX_EXTERNAL_RECIPIENTS = 10;
/** A report is money (sales, costs, profit). An email or a PDF cannot be cut per role, so a member who may not see money gets none. */
const mayGetReports = (member: { role: string }) => canViewMoney(roleFromClaim(member.role));

const viewerRefused = () => new AppError('A Viewer cannot see money, so they cannot be sent a report. Change their role first.', 400, 'REPORT_SCHEDULE_VIEWER_RECIPIENT');

/** The two switches beside the report email in Settings, and the ready-made report behind each. */
const REVIEW_EMAILS = [
  { key: 'weekly', template: 'WEEKLY_REVIEW' },
  { key: 'monthly', template: 'MONTHLY_REVIEW' },
] as const;
type ReviewEmailKey = (typeof REVIEW_EMAILS)[number]['key'];

export interface ScheduleInput {
  reportType: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  weekday?: number | null;
  dayOfMonth?: number | null;
  /** HH:MM, store-local. */
  sendTime: string;
  format: 'EMAIL_PDF' | 'EMAIL_LINK';
  memberUserIds: string[];
  externalEmails: string[];
}

const keyBytes = () => Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
const sign = (recipientId: string) => createHmac('sha256', keyBytes()).update(`report-unsubscribe:${recipientId}`).digest('base64url');
/** Derived, not stored: the same recipient always gets the same link, and a database read cannot forge one. */
export const unsubscribeToken = (recipientId: string) => `${recipientId}.${sign(recipientId)}`;
export function parseUnsubscribeToken(token: string): string | null {
  const [id, mac, extra] = token.split('.');
  if (!id || !mac || extra !== undefined || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = Buffer.from(sign(id));
  const given = Buffer.from(mac);
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

const timingOf = (s: { frequency: ScheduleTiming['frequency']; weekday: number | null; dayOfMonth: number | null; sendHour: number; sendMinute: number }): ScheduleTiming => ({
  frequency: s.frequency, weekday: s.weekday, dayOfMonth: s.dayOfMonth, sendHour: s.sendHour, sendMinute: s.sendMinute,
});
const pad = (n: number) => String(n).padStart(2, '0');
const normaliseEmail = (e: string) => e.trim().toLowerCase();
const errorText = (e: unknown) => (e instanceof AppError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e)).slice(0, 500);

/** A store with the profit and loss switched off gets the money summary instead. */
const typed = (template: ReportTemplate, profitAndLossOn: boolean): ReportTemplate => (template.reportType === 'PROFIT_AND_LOSS' && !profitAndLossOn ? { ...template, reportType: 'MONEY_SUMMARY' } : template);

interface TemplateNeeds {
  courier: boolean;
  ads: boolean;
  profitAndLoss: boolean;
}
/** Why a template cannot be turned on now, or null. */
function lacking(template: ReportTemplate, have: TemplateNeeds) {
  if (template.needsCourier && !have.courier) return { reason: 'Needs a courier', message: 'This report needs a courier. Connect one first.', code: 'REPORT_TEMPLATE_NEEDS_COURIER' };
  if (template.needsAds && !have.ads) return { reason: 'Needs an ad account', message: 'This report needs an ad account. Connect one first.', code: 'REPORT_TEMPLATE_NEEDS_ADS' };
  if (template.reportType === 'MONTH_END_PACK' && !have.profitAndLoss) return { reason: 'Needs the profit and loss', message: 'This report needs the profit and loss, which is not switched on for this store.', code: 'REPORT_TEMPLATE_NEEDS_PROFIT_AND_LOSS' };
  return null;
}

interface Deps {
  reports: { create: typeof reportService.create; get: typeof reportService.get; preview: typeof reportService.preview };
  /** `outside`: the copy for someone who is not in the store. */
  pdf: (storeId: string, reportId: string, outside?: boolean) => Promise<{ filename: string; body: Buffer }>;
  links: { create: typeof reportLinkService.create };
  send: typeof sendEmail;
  courierConnected: (storeId: string) => Promise<boolean>;
  adsConnected: (storeId: string) => Promise<boolean>;
  profitAndLossOn: (storeId: string) => Promise<boolean>;
}
const defaultDeps = (): Deps => ({ reports: reportService, pdf: (s, r, outside) => exportService.reportPdf(s, r, outside), links: reportLinkService, send: sendEmail, courierConnected: async (storeId) => (await courierModeService.get(storeId)) === 'bosta', adsConnected: (storeId) => reportService.adsConnected(storeId), profitAndLossOn: (storeId) => featureFlagService.isEnabledOrThrow(storeId, PROFIT_AND_LOSS_FLAG) });

export class ReportScheduleService {
  constructor(
    private readonly repository: ReportScheduleRepository = new ReportScheduleRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly deps: Deps = defaultDeps(),
  ) {}

  // ---- management -------------------------------------------------------------------------------------------------

  private async shape(storeId: string, row: ScheduleRow) {
    const members = await this.repository.members(storeId);
    const byUser = new Map(members.map((m) => [m.userId, m]));
    return {
      id: row.id, reportType: row.reportType, title: REPORT_TYPES[row.reportType]?.title ?? row.reportType, frequency: row.frequency, weekday: row.weekday, dayOfMonth: row.dayOfMonth,
      sendTime: `${pad(row.sendHour)}:${pad(row.sendMinute)}`, timezone: row.store.ianaTimezone, format: row.format, enabled: row.enabled,
      nextSendAt: row.enabled ? row.nextSendAt : null, lastRunAt: row.lastRunAt, lastResult: row.lastResult, lastError: row.lastError, lastReportId: row.lastReportId,
      recipients: row.recipients.map((r) => ({ id: r.id, kind: r.userId ? ('MEMBER' as const) : ('EXTERNAL' as const), userId: r.userId, name: r.userId ? (byUser.get(r.userId)?.user.name ?? null) : null, email: r.userId ? (byUser.get(r.userId)?.user.email ?? null) : r.email, unsubscribed: r.unsubscribedAt !== null })),
    };
  }

  async list(storeId: string) {
    const rows = await this.repository.list(storeId);
    return { schedules: await Promise.all(rows.map((r) => this.shape(storeId, r))) };
  }

  async get(storeId: string, id: string) {
    return this.shape(storeId, await this.require(storeId, id));
  }

  async create(storeId: string, userId: string | null, input: ScheduleInput) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    if ((await this.repository.count(storeId)) >= MAX_SCHEDULES_PER_STORE) throw new AppError(`At most ${MAX_SCHEDULES_PER_STORE} scheduled reports per store`, 409, 'REPORT_SCHEDULE_LIMIT');
    const data = this.dataOf(input, store.ianaTimezone);
    await this.requireMoneyRoles(storeId, input.memberUserIds, input.externalEmails);
    const recipients = await this.recipientsOf(storeId, input.memberUserIds, input.externalEmails);
    return this.shape(storeId, await this.repository.create(storeId, userId, data, recipients));
  }

  async update(storeId: string, id: string, input: Partial<ScheduleInput> & { enabled?: boolean }) {
    const current = await this.require(storeId, id);
    const merged: ScheduleInput = {
      reportType: input.reportType ?? current.reportType,
      frequency: input.frequency ?? current.frequency,
      weekday: input.frequency || input.weekday !== undefined ? (input.weekday ?? null) : current.weekday,
      dayOfMonth: input.frequency || input.dayOfMonth !== undefined ? (input.dayOfMonth ?? null) : current.dayOfMonth,
      sendTime: input.sendTime ?? `${pad(current.sendHour)}:${pad(current.sendMinute)}`,
      format: input.format ?? current.format,
      memberUserIds: [],
      externalEmails: [],
    };
    // Only people being added: someone already on the list who became a Viewer must not block other changes. They are skipped when it is sent.
    const before = new Set(current.recipients.flatMap((r) => (r.userId ? [r.userId] : r.email ? [normaliseEmail(r.email)] : [])));
    await this.requireMoneyRoles(
      storeId,
      (input.memberUserIds ?? []).filter((userId) => !before.has(userId)),
      (input.externalEmails ?? []).filter((email) => !before.has(normaliseEmail(email))),
    );
    const data = { ...this.dataOf(merged, current.store.ianaTimezone), enabled: input.enabled ?? current.enabled };
    const recipients = input.memberUserIds || input.externalEmails
      ? await this.recipientsOf(
          storeId,
          input.memberUserIds ?? current.recipients.flatMap((r) => (r.userId ? [r.userId] : [])),
          input.externalEmails ?? current.recipients.flatMap((r) => (r.email ? [r.email] : [])),
        )
      : undefined;
    return this.shape(storeId, await this.repository.update(id, data, recipients));
  }

  async remove(storeId: string, id: string) {
    await this.require(storeId, id);
    await this.repository.remove(id);
    return { deleted: true };
  }

  async history(storeId: string, id: string, limit: number) {
    await this.require(storeId, id);
    return { deliveries: await this.repository.deliveries(id, limit) };
  }

  /** "Send now": queue a delivery that is due immediately. It follows the same path, retries and history as a scheduled one. */
  async runNow(storeId: string, id: string) {
    const schedule = await this.require(storeId, id);
    await this.repository.enqueueNow(schedule.id, this.now());
    return { queued: true };
  }

  private async require(storeId: string, id: string) {
    const row = await this.repository.find(storeId, id);
    if (!row) throw new AppError('Scheduled report not found', 404, 'REPORT_SCHEDULE_NOT_FOUND');
    return row;
  }

  private dataOf(input: ScheduleInput, timeZone: string) {
    if (!REPORT_TYPES[input.reportType]) throw new AppError(`Unknown report type ${input.reportType}`, 400, 'REPORT_TYPE_UNKNOWN');
    if (isWholeMonthReport(input.reportType) && input.frequency !== 'MONTHLY') throw new AppError(`A ${REPORT_TYPES[input.reportType]!.title.toLowerCase()} covers a whole month, so it can only be sent monthly`, 400, 'REPORT_SCHEDULE_INVALID');
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(input.sendTime);
    if (!match) throw new AppError('Send time must be HH:MM, 24-hour, in the store time zone', 400, 'REPORT_SCHEDULE_INVALID');
    const weekday = input.frequency === 'WEEKLY' ? (input.weekday ?? null) : null;
    const dayOfMonth = input.frequency === 'MONTHLY' ? (input.dayOfMonth ?? null) : null;
    if (input.frequency === 'WEEKLY' && (weekday === null || weekday < 1 || weekday > 7)) throw new AppError('Choose the weekday (1 Monday to 7 Sunday)', 400, 'REPORT_SCHEDULE_INVALID');
    if (input.frequency === 'MONTHLY' && (dayOfMonth === null || dayOfMonth < 1 || dayOfMonth > 31)) throw new AppError('Choose the day of the month (1 to 31)', 400, 'REPORT_SCHEDULE_INVALID');
    const timing: ScheduleTiming = { frequency: input.frequency, weekday, dayOfMonth, sendHour: Number(match[1]), sendMinute: Number(match[2]) };
    return { reportType: input.reportType, ...timing, format: input.format, enabled: true, nextSendAt: nextSendAfter(timing, timeZone, this.now()) };
  }

  /** Also when a Viewer's own address is typed as an outside one. */
  private async requireMoneyRoles(storeId: string, userIds: string[], emails: string[]) {
    if (userIds.length + emails.length === 0) return;
    const typed = new Set(emails.map(normaliseEmail));
    const viewers = (await this.repository.members(storeId)).filter((m) => !mayGetReports(m));
    if (viewers.some((m) => userIds.includes(m.userId) || typed.has(normaliseEmail(m.user.email)))) throw viewerRefused();
  }

  private async recipientsOf(storeId: string, memberUserIds: string[], externalEmails: string[]): Promise<RecipientInput[]> {
    const ids = [...new Set(memberUserIds)];
    const emails = [...new Set(externalEmails.map(normaliseEmail))];
    if (emails.length > MAX_EXTERNAL_RECIPIENTS) throw new AppError(`At most ${MAX_EXTERNAL_RECIPIENTS} outside recipients`, 400, 'REPORT_SCHEDULE_INVALID');
    if (ids.length + emails.length === 0) throw new AppError('Add at least one recipient', 400, 'REPORT_SCHEDULE_INVALID');
    const members = await this.repository.members(storeId, ids);
    if (members.length !== ids.length) throw new AppError('Every member recipient must belong to this store', 400, 'REPORT_SCHEDULE_INVALID');
    const memberEmails = new Set(members.map((m) => normaliseEmail(m.user.email)));
    return [...ids.map((userId) => ({ userId })), ...emails.filter((e) => !memberEmails.has(e)).map((email) => ({ email }))];
  }

  // ---- report emails (Settings) ------------------------------------------------------------------------------------

  /** The schedule behind one of the two switches: the merchant's own weekly or monthly review, wherever it was made. */
  private async reviewSchedules(storeId: string) {
    const rows = await this.repository.list(storeId);
    return REVIEW_EMAILS.map(({ key, template }) => ({ key, template: findReportTemplate(template)!, row: rows.find((r) => r.reportType === findReportTemplate(template)!.reportType) ?? null }));
  }

  /** Where the weekly and monthly reviews go, for the one field in Settings. The same schedules as on the Reports page. */
  async emails(storeId: string) {
    const reviews = await this.reviewSchedules(storeId);
    const shaped = await Promise.all(reviews.map(async ({ key, row }) => ({ key, schedule: row ? await this.shape(storeId, row) : null })));
    const recipients = shaped.flatMap((s) => s.schedule?.recipients ?? []);
    const addresses = (list: typeof recipients) => [...new Set(list.flatMap((r) => (r.email ? [r.email] : [])))];
    return {
      /** False when this server has no mail provider set up, so the screen can say that nothing is sent. */
      canSend: Boolean(env.RESEND_API_KEY && env.RESEND_FROM),
      emails: addresses(recipients.filter((r) => !r.unsubscribed)),
      /** Asked not to get these emails. They get nothing, also when the address is typed again. */
      unsubscribed: addresses(recipients.filter((r) => r.unsubscribed)),
      ...(Object.fromEntries(shaped.map(({ key, schedule }) => [key, { on: schedule?.enabled ?? false, scheduleId: schedule?.id ?? null, nextSendAt: schedule?.nextSendAt ?? null, lastResult: schedule?.lastResult ?? null }])) as Record<ReviewEmailKey, { on: boolean; scheduleId: string | null; nextSendAt: Date | null; lastResult: string | null }>),
    };
  }

  /** The next weekly or monthly email as it would look now. Nothing is saved or sent. */
  async previewEmail(storeId: string, key: ReviewEmailKey) {
    const template = findReportTemplate(REVIEW_EMAILS.find((r) => r.key === key)!.template)!;
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const period = periodFor(template.frequency, this.now(), store.ianaTimezone);
    const snapshot = (await this.deps.reports.preview(storeId, { type: template.reportType, ...period })) as unknown as EmailSnapshot;
    return { report: key, period, ...buildReportEmail({ snapshot, linkUrl: null, pdfAttached: false, unsubscribeUrl: null, openUrl: frontendUrl('/reports') }), content: snapshot.content };
  }

  /** Saves the addresses and the two switches. An address of a team member stays theirs; any other gets an unsubscribe link. */
  async setEmails(storeId: string, userId: string | null, input: { emails: string[] } & Record<ReviewEmailKey, boolean>) {
    const wanted = [...new Set(input.emails.map(normaliseEmail))];
    const members = (await this.repository.members(storeId)).filter((m) => wanted.includes(normaliseEmail(m.user.email)));
    const taken = new Set(members.map((m) => normaliseEmail(m.user.email)));
    const externalEmails = wanted.filter((e) => !taken.has(e));
    const reviews = (await this.reviewSchedules(storeId)).map((review) => {
      const on = new Set((review.row?.recipients ?? []).flatMap((r) => (r.userId ? [r.userId] : [])));
      // A Viewer stays where they already are (they are skipped when it is sent) and is added nowhere.
      return { ...review, on, to: { memberUserIds: members.filter((m) => mayGetReports(m) || on.has(m.userId)).map((m) => m.userId), externalEmails } };
    });
    // Everything that can be refused for a Viewer is refused before the first of the two is saved.
    const newViewer = members.some((m) => !mayGetReports(m) && !reviews.some((r) => r.on.has(m.userId)));
    const nobodyLeft = members.length > 0 && reviews.some((r) => (r.row || input[r.key]) && r.to.memberUserIds.length + externalEmails.length === 0);
    if (newViewer || nobodyLeft) throw viewerRefused();
    for (const { key, template, row, to } of reviews) {
      if (row) await this.update(storeId, row.id, { ...to, enabled: input[key] });
      else if (input[key])
        await this.create(storeId, userId, { reportType: template.reportType, frequency: template.frequency, weekday: template.weekday, dayOfMonth: template.dayOfMonth, sendTime: template.sendTime, format: template.format, ...to });
    }
    return this.emails(storeId);
  }

  // ---- templates ---------------------------------------------------------------------------------------------------

  /** The ready-made reports, each with whether it can be turned on now. A template that needs a courier says so when none is connected. */
  async templates(storeId: string) {
    const have = await this.templateNeeds(storeId);
    return {
      courierConnected: have.courier,
      templates: REPORT_TEMPLATES.map((t) => typed(t, have.profitAndLoss)).map((t) => ({
        key: t.key, group: t.group, title: t.title, description: t.description, reportType: t.reportType, frequency: t.frequency, weekday: t.weekday, dayOfMonth: t.dayOfMonth, sendTime: t.sendTime, format: t.format,
        needsCourier: t.needsCourier, needsAds: t.needsAds ?? false, available: lacking(t, have) === null, unavailableReason: lacking(t, have)?.reason ?? null,
      })),
    };
  }

  private async templateNeeds(storeId: string): Promise<TemplateNeeds> {
    const [courier, ads, profitAndLoss] = await Promise.all([this.deps.courierConnected(storeId), this.deps.adsConnected(storeId), this.deps.profitAndLossOn(storeId)]);
    return { courier, ads, profitAndLoss };
  }

  private async template(storeId: string, key: string) {
    const template = findReportTemplate(key);
    if (!template) throw new AppError('Unknown report template', 404, 'REPORT_TEMPLATE_NOT_FOUND');
    const have = await this.templateNeeds(storeId);
    const lack = lacking(template, have);
    if (lack) throw new AppError(lack.message, 409, lack.code);
    return typed(template, have.profitAndLoss);
  }

  /** "Turn on": an ordinary schedule made from the template (same path as a hand-made one), sent to the person who turned it on. The merchant can edit it afterwards. */
  async turnOnTemplate(storeId: string, userId: string, key: string) {
    const template = await this.template(storeId, key);
    return this.create(storeId, userId, {
      reportType: template.reportType, frequency: template.frequency, weekday: template.weekday, dayOfMonth: template.dayOfMonth, sendTime: template.sendTime, format: template.format, memberUserIds: [userId], externalEmails: [],
    });
  }

  /**
   * "Send me a sample now": the report for the period a real send would cover, with current data, once, to the signed-in user only.
   * It never reaches other recipients and does not touch any schedule.
   */
  async sendSample(storeId: string, userId: string, key: string) {
    const template = await this.template(storeId, key);
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    const [member] = await this.repository.members(storeId, [userId]);
    if (!member) throw new AppError('You are not a member of this store', 403, 'FORBIDDEN');
    const period = periodFor(template.frequency, this.now(), store.ianaTimezone);
    let reportId: string;
    try {
      reportId = (await this.deps.reports.create(storeId, userId, { type: template.reportType, ...period })).id;
    } catch (error) {
      if (error instanceof AppError && error.code === 'REPORT_ALREADY_EXISTS') reportId = (error.details as { reportId: string }).reportId;
      else if (error instanceof AppError && error.code === 'REPORT_BLOCKED') throw new AppError('There is not enough connected data to make this report yet.', 409, 'REPORT_BLOCKED', error.details);
      else throw error;
    }
    const snapshot = (await this.deps.reports.get(storeId, reportId)) as unknown as EmailSnapshot;
    const pdf = template.format === 'EMAIL_PDF' ? await this.deps.pdf(storeId, reportId) : null;
    const linkUrl = template.format === 'EMAIL_LINK' ? (await this.deps.links.create(storeId, userId, { reportId, expiresInDays: 30 })).url : null;
    const email = buildReportEmail({ snapshot, linkUrl, pdfAttached: pdf !== null, unsubscribeUrl: null, openUrl: frontendUrl('/reports') });
    await this.deps.send({
      to: member.user.email, ...email, subject: `Sample: ${email.subject}`, idempotencyKey: `metrico-report-sample/${storeId}/${userId}/${key}/${this.now().toISOString().slice(0, 16)}`,
      ...(pdf ? { attachments: [{ filename: pdf.filename, content: pdf.body.toString('base64') }] } : {}),
    });
    return { sent: true, to: 'you', period };
  }

  // ---- unsubscribe -------------------------------------------------------------------------------------------------

  async unsubscribe(token: string) {
    const id = parseUnsubscribeToken(token);
    const recipient = id ? await this.repository.recipient(id) : null;
    if (!recipient || !recipient.email) throw new AppError('This link is not valid', 404, 'REPORT_UNSUBSCRIBE_NOT_FOUND');
    await this.repository.unsubscribe(recipient.id, this.now());
    return { unsubscribed: true };
  }

  // ---- worker ------------------------------------------------------------------------------------------------------

  /** One pass of the worker: make deliveries for what is due, then send what is ready. `more` asks to be run again at once. */
  async processDue(limit = 10) {
    const enqueued = await this.repository.enqueueDue(this.now(), 50, (schedule, from) => nextSendAfter(timingOf(schedule), schedule.store.ianaTimezone, from));
    let processed = 0;
    for (; processed < limit; processed++) {
      const delivery = await this.repository.claimDelivery(this.now());
      if (!delivery) break;
      await this.deliver(delivery);
    }
    return { enqueued, processed, more: processed >= limit };
  }

  private async deliver(delivery: ClaimedDelivery) {
    const { schedule } = delivery;
    const storeId = schedule.storeId;
    const timeZone = schedule.store.ianaTimezone;
    const period = periodFor(schedule.frequency, delivery.dueAt, timeZone);
    const delivered = new Set(delivery.delivered);
    let reportId = delivery.reportId;
    let linkId: string | null = null;
    try {
      if (!reportId) {
        try {
          reportId = (await this.deps.reports.create(storeId, null, { type: schedule.reportType, ...period })).id;
        } catch (error) {
          if (error instanceof AppError && error.code === 'REPORT_ALREADY_EXISTS') reportId = (error.details as { reportId: string }).reportId;
          else if (error instanceof AppError && error.code === 'REPORT_BLOCKED') return await this.skipped(delivery, period, error);
          else throw error;
        }
      }
      const snapshot = (await this.deps.reports.get(storeId, reportId)) as unknown as EmailSnapshot;
      const recipients = await this.eligible(schedule);
      if (recipients.length === 0 && delivered.size === 0) throw new AppError('Nobody on the list can be sent this report: they left the store, unsubscribed, or are Viewers, who cannot see money.', 409, 'REPORT_SCHEDULE_NO_RECIPIENTS');

      // Someone outside the store never gets what the store keeps for itself, in the email or in the PDF.
      const outsideSnapshot = { ...snapshot, content: withoutInternalParts(snapshot.content) };
      const pdfFor = async (outside: boolean) => (schedule.format === 'EMAIL_PDF' && recipients.some((r) => r.external === outside && !delivered.has(r.id)) ? this.deps.pdf(storeId, reportId!, outside) : null);
      const pdfs = { inside: await pdfFor(false), outside: await pdfFor(true) };
      let linkUrl: string | null = null;
      if (schedule.format === 'EMAIL_LINK' && recipients.some((r) => !delivered.has(r.id))) {
        const link = await this.deps.links.create(storeId, null, { reportId, expiresInDays: 30 });
        linkUrl = link.url;
        linkId = link.id;
      }
      let failed = 0;
      let lastFailure = '';
      for (const recipient of recipients) {
        if (delivered.has(recipient.id)) continue;
        const token = recipient.external ? unsubscribeToken(recipient.id) : null;
        const pdf = recipient.external ? pdfs.outside : pdfs.inside;
        const email = buildReportEmail({ snapshot: recipient.external ? outsideSnapshot : snapshot, linkUrl, pdfAttached: pdf !== null, unsubscribeUrl: token ? frontendUrl(`/unsubscribe/reports/${token}`) : null, openUrl: frontendUrl('/reports') });
        try {
          await this.deps.send({
            to: recipient.email, ...email, idempotencyKey: `metrico-report/${delivery.id}/${recipient.id}`,
            ...(pdf ? { attachments: [{ filename: pdf.filename, content: pdf.body.toString('base64') }] } : {}),
            ...(token ? { headers: { 'List-Unsubscribe': `<${reportUnsubscribeApiUrl(token)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
          });
          delivered.add(recipient.id);
        } catch (error) {
          failed++;
          lastFailure = errorText(error);
        }
      }
      if (failed > 0) throw new AppError(`${failed} of ${recipients.length} emails could not be sent. ${lastFailure}`, 502, 'REPORT_EMAIL_FAILED');
      await this.repository.finish(delivery.id, schedule.id, this.now(), {
        result: snapshot.completeness === 'COMPLETE' ? 'SENT' : 'SENT_PARTIAL', lastError: null, delivered: [...delivered], reportId, periodFrom: period.from, periodTo: period.to, linkId,
      });
    } catch (error) {
      const message = errorText(error);
      if (delivery.attempts >= MAX_ATTEMPTS) {
        logger.error({ deliveryId: delivery.id, code: error instanceof AppError ? error.code : 'ERROR' }, 'Scheduled report failed after the last attempt');
        await this.repository.finish(delivery.id, schedule.id, this.now(), { result: 'FAILED', lastError: message, delivered: [...delivered], reportId, periodFrom: period.from, periodTo: period.to, linkId });
      } else {
        await this.repository.retryLater(delivery.id, { nextAttemptAt: new Date(this.now().getTime() + retryDelayMs(delivery.attempts)), lastError: message, delivered: [...delivered], reportId, periodFrom: period.from, periodTo: period.to });
      }
    }
  }

  /** Nothing could be produced: nothing is sent to the recipients, and the store's owners are told why. */
  private async skipped(delivery: ClaimedDelivery, period: { from: string; to: string }, error: AppError) {
    const { schedule } = delivery;
    const missing = (error.details as { missing?: Array<{ section?: string; reason?: string }> } | undefined)?.missing ?? [];
    const reasons = missing.length > 0 ? missing.map((m) => m.reason ?? 'A required source is not ready').filter((r, i, all) => all.indexOf(r) === i) : [error.message];
    let note: string | null = reasons.join(' | ');
    try {
      const owners = (await this.repository.members(schedule.storeId)).filter((m) => m.role === 'OWNER');
      const mail = buildSkippedEmail({ title: REPORT_TYPES[schedule.reportType]?.title ?? schedule.reportType, period, reasons, openUrl: frontendUrl('/settings/integrations') });
      for (const owner of owners) await this.deps.send({ to: owner.user.email, ...mail, idempotencyKey: `metrico-report-skipped/${delivery.id}/${owner.userId}` });
    } catch (mailError) {
      note = `${note} (the owner could not be emailed: ${errorText(mailError)})`;
    }
    await this.repository.finish(delivery.id, schedule.id, this.now(), { result: 'SKIPPED_BLOCKED', lastError: note, delivered: [], reportId: null, periodFrom: period.from, periodTo: period.to, linkId: null });
  }

  /** People who should get this send now: members still in the store who may see money, and outside addresses that have not unsubscribed. */
  private async eligible(schedule: ScheduleRow): Promise<Array<{ id: string; email: string; external: boolean }>> {
    const everyone = await this.repository.members(schedule.storeId);
    const members = new Map(everyone.filter(mayGetReports).map((m) => [m.userId, m.user.email]));
    const viewers = new Set(everyone.filter((m) => !mayGetReports(m)).map((m) => normaliseEmail(m.user.email)));
    const out: Array<{ id: string; email: string; external: boolean }> = [];
    for (const r of schedule.recipients) {
      if (r.userId) {
        const email = members.get(r.userId);
        if (email) out.push({ id: r.id, email, external: false });
      } else if (r.email && !r.unsubscribedAt && !viewers.has(normaliseEmail(r.email))) out.push({ id: r.id, email: r.email, external: true });
    }
    return out;
  }
}

export const reportScheduleService = new ReportScheduleService();
