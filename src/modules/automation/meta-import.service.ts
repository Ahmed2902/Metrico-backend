import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../errors/app-error.js';
import { prisma } from '../../lib/prisma.js';
import { billingService } from '../billing/billing.service.js';
import { type MetaDailyInput, validateImportTime } from './meta-import.schema.js';

export const importTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const invalidKey = () =>
  new AppError('The import key is invalid or has been revoked.', 401, 'IMPORT_KEY_INVALID');

export class MetaImportService {
  async status(storeId: string) {
    const [connection, rows, total] = await Promise.all([
      prisma.automationMetaConnection.findUnique({
        where: { storeId },
        select: {
          tokenHint: true,
          tokenHash: true,
          lastCheckedAt: true,
          lastReceivedAt: true,
        },
      }),
      prisma.automationMetaDaily.findMany({
        where: { storeId },
        orderBy: [{ reportDate: 'desc' }, { accountId: 'asc' }],
        take: 30,
      }),
      prisma.automationMetaDaily.count({ where: { storeId } }),
    ]);
    return {
      enabled: Boolean(connection?.tokenHash),
      keyHint: connection?.tokenHint ?? null,
      lastCheckedAt: connection?.lastCheckedAt ?? null,
      lastReceivedAt: connection?.lastReceivedAt ?? null,
      totalRows: total,
      rows: rows.map((r) => ({
        accountId: r.accountId,
        accountName: r.accountName,
        date: r.reportDate.toISOString().slice(0, 10),
        currency: r.currency,
        spend: r.spend.toString(),
        impressions: r.impressions.toString(),
        clicks: r.clicks.toString(),
        observedAt: r.observedAt,
        receivedAt: r.receivedAt,
      })),
    };
  }

  async rotate(storeId: string) {
    const token = 'mtr_import_' + randomBytes(32).toString('base64url');
    await prisma.automationMetaConnection.upsert({
      where: { storeId },
      create: { storeId, tokenHash: importTokenHash(token), tokenHint: token.slice(-6) },
      update: {
        tokenHash: importTokenHash(token),
        tokenHint: token.slice(-6),
        lastCheckedAt: null,
      },
    });
    return { token, keyHint: token.slice(-6) };
  }

  async revoke(storeId: string) {
    await prisma.automationMetaConnection.updateMany({
      where: { storeId },
      data: { tokenHash: null, tokenHint: null },
    });
    return { enabled: false };
  }

  async clearReports(storeId: string) {
    return prisma.$transaction(async (tx) => {
      // Same per-store lock as ingestion/rotation. Deletion cannot race an accepted writer.
      await tx.$queryRaw`SELECT "storeId" FROM "AutomationMetaConnection" WHERE "storeId"=${storeId}::uuid FOR UPDATE`;
      await tx.automationMetaConnection.updateMany({
        where: { storeId },
        data: { tokenHash: null, tokenHint: null, lastReceivedAt: null, lastCheckedAt: null },
      });
      await tx.automationMetaDaily.deleteMany({ where: { storeId } });
      return { enabled: false, totalRows: 0 };
    });
  }

  async receive(token: string, input?: MetaDailyInput) {
    if (!/^mtr_import_[A-Za-z0-9_-]{43}$/.test(token)) throw invalidKey();
    const tokenHash = importTokenHash(token);
    const connection = await prisma.automationMetaConnection.findUnique({
      where: { tokenHash },
      select: { storeId: true },
    });
    if (!connection) throw invalidKey();
    const storeId = connection.storeId;
    const installed = await prisma.shopifyConnection.findUnique({
      where: { storeId },
      select: { status: true },
    });
    if (installed?.status !== 'ACTIVE')
      throw new AppError(
        'Reconnect Shopify before importing reports.',
        403,
        'SHOPIFY_INSTALL_REQUIRED',
      );
    await billingService.requireActive(storeId);
    if (input) {
      const error = validateImportTime(input);
      if (error) throw new AppError(error, 400, 'IMPORT_TIME_INVALID');
    }
    return prisma.$transaction(async (tx) => {
      // Rotation/revocation update this row and acquire the same lock. Re-check the hash after
      // waiting, so an in-flight request cannot continue with a revoked key.
      const keys = await tx.$queryRaw<Array<{ storeId: string }>>`
        SELECT "storeId" FROM "AutomationMetaConnection" WHERE "storeId"=${storeId}::uuid AND "tokenHash"=${tokenHash} FOR UPDATE`;
      if (!keys.length) throw invalidKey();
      if (!input) {
        await tx.automationMetaConnection.update({
          where: { storeId },
          data: { lastCheckedAt: new Date() },
        });
        return { ok: true, receiver: 'metrico', kind: 'connection_check', savedRows: 0 };
      }
      // A different currency for an already-observed account is not silently mixed into a series.
      const account = await tx.automationMetaDaily.findFirst({
        where: { storeId, accountId: input.account_id },
        select: { currency: true },
      });
      if (account && account.currency !== input.account_currency) {
        throw new AppError(
          'This account was imported with a different currency. Check the mapping; clear imported reports before changing account currency.',
          409,
          'IMPORT_CURRENCY_CONFLICT',
        );
      }
      const changed = await tx.$executeRaw`
        INSERT INTO "AutomationMetaDaily" ("storeId","accountId","reportDate","accountName","currency","spend","impressions","clicks","observedAt","receivedAt")
        VALUES (${storeId}::uuid,${input.account_id},${input.date_start}::date,${input.account_name},${input.account_currency},${input.spend}::numeric,${input.impressions}::bigint,${input.clicks}::bigint,${input.observed_at},CURRENT_TIMESTAMP)
        ON CONFLICT ("storeId","accountId","reportDate") DO UPDATE SET
          "accountName"=EXCLUDED."accountName", "spend"=EXCLUDED."spend", "impressions"=EXCLUDED."impressions",
          "clicks"=EXCLUDED."clicks", "observedAt"=EXCLUDED."observedAt", "receivedAt"=EXCLUDED."receivedAt"
        WHERE "AutomationMetaDaily"."observedAt" < EXCLUDED."observedAt"`;
      if (changed)
        await tx.automationMetaConnection.update({
          where: { storeId },
          data: { lastReceivedAt: new Date() },
        });
      return {
        ok: true,
        kind: 'daily_snapshot',
        savedRows: changed,
        status: changed ? 'saved' : 'duplicate_or_older',
        accountId: input.account_id,
        date: input.date_start,
      };
    });
  }
}
export const metaImportService = new MetaImportService();
