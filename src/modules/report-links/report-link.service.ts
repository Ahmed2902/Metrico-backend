import { createHash, randomBytes } from 'node:crypto';

import { frontendUrl } from '../../config/public-urls.js';
import { AppError } from '../../errors/app-error.js';
import { reportService } from '../reports/index.js';
import { publicReportView, type SnapshotForPublic } from './public-view.js';
import { ReportLinkRepository } from './report-link.repository.js';

export const DEFAULT_EXPIRY_DAYS = 30;
export const MAX_EXPIRY_DAYS = 365;
export const MAX_ACTIVE_LINKS_PER_REPORT = 20;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DAY = 86_400_000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const NOT_FOUND = () => new AppError('This link is not available', 404, 'REPORT_LINK_NOT_FOUND');

type LinkRow = NonNullable<Awaited<ReturnType<ReportLinkRepository['find']>>>;

export function linkStatus(link: { expiresAt: Date | null; revokedAt: Date | null }, now: Date): 'ACTIVE' | 'EXPIRED' | 'REVOKED' {
  if (link.revokedAt) return 'REVOKED';
  if (link.expiresAt && link.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'ACTIVE';
}

export class ReportLinkService {
  constructor(
    private readonly repository: ReportLinkRepository = new ReportLinkRepository(),
    private readonly now: () => Date = () => new Date(),
    private readonly reports: { get: (storeId: string, reportId: string) => Promise<unknown> } = reportService,
  ) {}

  private shape(link: LinkRow) {
    return {
      id: link.id, reportId: link.reportId, status: linkStatus(link, this.now()), expiresAt: link.expiresAt, revokedAt: link.revokedAt,
      viewCount: link.viewCount, lastViewedAt: link.lastViewedAt, createdAt: link.createdAt, createdByUserId: link.createdByUserId,
    };
  }

  /** The token appears in this response and nowhere else: only its hash is stored. */
  async create(storeId: string, userId: string | null, input: { reportId: string; expiresInDays?: number; neverExpires?: boolean }) {
    if (!(await this.repository.reportExists(storeId, input.reportId))) throw new AppError('Report not found', 404, 'REPORT_NOT_FOUND');
    const now = this.now();
    if ((await this.repository.activeCount(storeId, input.reportId, now)) >= MAX_ACTIVE_LINKS_PER_REPORT) {
      throw new AppError(`A report can have at most ${MAX_ACTIVE_LINKS_PER_REPORT} active links. Revoke one first.`, 409, 'REPORT_LINK_LIMIT');
    }
    const days = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
    const expiresAt = input.neverExpires ? null : new Date(now.getTime() + days * DAY);
    const token = randomBytes(32).toString('base64url');
    const link = await this.repository.create({ storeId, reportId: input.reportId, tokenHash: hashToken(token), expiresAt, createdByUserId: userId, createdAt: now });
    return { ...this.shape(link), token, url: frontendUrl(`/shared/reports/${token}`) };
  }

  async list(storeId: string, reportId?: string) {
    return { links: (await this.repository.list(storeId, reportId)).map((l) => this.shape(l)) };
  }

  async revoke(storeId: string, userId: string | null, linkId: string) {
    const link = await this.repository.find(storeId, linkId);
    if (!link) throw new AppError('Link not found', 404, 'REPORT_LINK_NOT_FOUND');
    await this.repository.revoke(linkId, userId, this.now());
    return this.shape((await this.repository.find(storeId, linkId))!);
  }

  async accessLog(storeId: string, linkId: string, limit: number) {
    const link = await this.repository.find(storeId, linkId);
    if (!link) throw new AppError('Link not found', 404, 'REPORT_LINK_NOT_FOUND');
    return { link: this.shape(link), accesses: await this.repository.accesses(linkId, limit), retentionDays: 90 };
  }

  /** The public read. Every way of not being allowed looks the same to the caller: 404. */
  async publicRead(token: string, country: string | null) {
    if (!TOKEN_PATTERN.test(token)) throw NOT_FOUND();
    const link = await this.repository.byTokenHash(hashToken(token));
    if (!link) throw NOT_FOUND();
    const now = this.now();
    const status = linkStatus(link, now);
    if (status !== 'ACTIVE') {
      await this.repository.record(link.id, status === 'REVOKED' ? 'REVOKED' : 'EXPIRED', country, now);
      throw NOT_FOUND();
    }
    if (!(await this.repository.shopifyConnected(link.storeId))) throw NOT_FOUND();
    let snapshot: SnapshotForPublic;
    try {
      snapshot = (await this.reports.get(link.storeId, link.reportId)) as SnapshotForPublic;
    } catch {
      throw NOT_FOUND();
    }
    await this.repository.record(link.id, 'VIEWED', country, now);
    return publicReportView(snapshot, link);
  }
}

export const reportLinkService = new ReportLinkService();
