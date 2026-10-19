import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import type { Prisma, MakeMetaConnection } from '../../generated/prisma/client.js';
import { AppError } from '../../errors/app-error.js';
import { billingService } from '../billing/billing.service.js';
import { encryptSecret, decryptSecret } from '../integrations/integration.utils.js';
import { MakeClient, makeZoneSchema, object } from './make.client.js';
import { makeTemplate, verifyBlueprint, type MakeKind } from './make.blueprints.js';
import { parseMakeReports } from './make.reports.js';

export const makeConnectSchema = z
  .object({
    zone: makeZoneSchema,
    teamId: z.number().int().positive(),
    apiToken: z
      .string()
      .trim()
      .min(16)
      .max(512)
      .regex(/^[A-Za-z0-9_.~-]+$/),
  })
  .strict();
export const makeSettingsSchema = z
  .object({
    reportingEnabled: z.boolean(),
    capiEnabled: z.boolean(),
    funnelEvents: z.boolean(),
    dailyEventLimit: z.number().int().min(1).max(10000),
    overlapConfirmed: z.boolean(),
  })
  .strict();
const noConnection = () =>
  new AppError('Connect your own Make workspace first.', 409, 'MAKE_CONNECTION_REQUIRED');
const DAY = 86_400_000;
const publicConnection = (c: MakeMetaConnection | null) =>
  c
    ? {
        connected: Boolean(c.apiTokenCiphertext),
        zone: c.zone,
        teamId: c.teamId,
        verifiedAt: c.verifiedAt,
        capiTestedAt: c.capiTestedAt,
        accountId: c.accountId,
        pixelId: c.pixelId,
        reportingEnabled: c.reportingEnabled,
        capiEnabled: c.capiEnabled,
        funnelEvents: c.funnelEvents,
        dailyEventLimit: c.dailyEventLimit,
        lastSyncAt: c.lastSyncAt,
        nextSyncAt: c.nextSyncAt,
        lastError: c.lastError,
        insightsScenarioId: c.insightsScenarioId,
        capiScenarioId: c.capiScenarioId,
        insightsUrl: c.insightsScenarioId
          ? `https://${c.zone}.make.com/${c.teamId}/scenarios/${c.insightsScenarioId}/edit`
          : null,
        capiUrl: c.capiScenarioId
          ? `https://${c.zone}.make.com/${c.teamId}/scenarios/${c.capiScenarioId}/edit`
          : null,
      }
    : null;

export class MakeMetaService {
  client(c: MakeMetaConnection) {
    if (!c.apiTokenCiphertext) throw noConnection();
    return new MakeClient(makeZoneSchema.parse(c.zone), decryptSecret(c.apiTokenCiphertext));
  }
  async connection(storeId: string) {
    const c = await prisma.makeMetaConnection.findUnique({ where: { storeId } });
    if (!c?.apiTokenCiphertext) throw noConnection();
    return c;
  }
  async requireShopify(storeId: string) {
    const s = await prisma.shopifyConnection.findUnique({
      where: { storeId },
      select: { status: true },
    });
    if (s?.status !== 'ACTIVE')
      throw new AppError(
        'Reconnect Shopify before enabling Make.',
        403,
        'SHOPIFY_INSTALL_REQUIRED',
      );
    await billingService.requireAdProviderReadOnly(storeId, 'META');
  }
  async status(storeId: string) {
    const [c, facts, budget, deliveries] = await Promise.all([
      prisma.makeMetaConnection.findUnique({ where: { storeId } }),
      prisma.makeMetaFact.findMany({
        where: { storeId },
        orderBy: [{ reportDate: 'desc' }, { level: 'asc' }, { entityId: 'asc' }],
        take: 60,
      }),
      prisma.makeMetaBudget.findUnique({
        where: { storeId_day: { storeId, day: new Date(new Date().toISOString().slice(0, 10)) } },
      }),
      prisma.conversionDelivery.groupBy({
        by: ['status'],
        where: {
          storeId,
          provider: 'META',
          destination: { configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
        },
        _count: true,
      }),
    ]);
    return {
      connection: publicConnection(c),
      facts,
      usage: {
        insightsAttempts: budget?.insightsAttempts ?? 0,
        capiAttempts: budget?.capiAttempts ?? 0,
      },
      deliveries,
      coverage: {
        dailyAccount: true,
        dailyAds: true,
        attribution: 'Meta account attribution settings; impression reporting time',
        reach: 'Native account/day only; do not add reach or unique metrics across days or ads.',
        unavailable: [
          'creative bodies and assets',
          'ad budgets and statuses',
          'cross-day unique reach',
          'customer enhanced matching through Make',
        ],
        matching:
          'Consented fbc, fbp, browser user agent and collector IP. Customer hashes remain protected; they are not sent through an unverified native hashing path.',
      },
    };
  }
  async connect(storeId: string, input: z.infer<typeof makeConnectSchema>) {
    await this.requireShopify(storeId);
    const client = new MakeClient(input.zone, input.apiToken);
    const team = object((await client.call(`/teams/${input.teamId}`)).team);
    if (team.id !== input.teamId)
      throw new AppError('The Make token cannot access that team.', 403, 'MAKE_TEAM_MISMATCH');
    await prisma.$transaction(async (tx) => {
      await tx.conversionDestination.updateMany({
        where: { storeId, configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
        data: { status: 'DISABLED' },
      });
      const data = {
        zone: input.zone,
        teamId: input.teamId,
        apiTokenCiphertext: encryptSecret(input.apiToken),
        revision: randomUUID(),
        insightsScenarioId: null,
        capiScenarioId: null,
        verifiedAt: null,
        capiTestedAt: null,
        accountId: null,
        pixelId: null,
        reportingEnabled: false,
        capiEnabled: false,
        funnelEvents: false,
        lastError: null,
        syncLeaseUntil: null,
      };
      await tx.makeMetaConnection.upsert({
        where: { storeId },
        create: { storeId, ...data },
        update: data,
      });
    });
    return this.status(storeId);
  }
  async disconnect(storeId: string) {
    await prisma.$transaction(async (tx) => {
      await tx.makeMetaConnection.updateMany({
        where: { storeId },
        data: {
          apiTokenCiphertext: null,
          revision: randomUUID(),
          verifiedAt: null,
          capiTestedAt: null,
          capiEnabled: false,
          reportingEnabled: false,
        },
      });
      await tx.conversionDestination.updateMany({
        where: { storeId, configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
        data: { status: 'DISABLED' },
      });
      await tx.conversionDelivery.updateMany({
        where: {
          storeId,
          status: { in: ['PENDING', 'RETRY'] },
          destination: { configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
        },
        data: {
          status: 'SKIPPED',
          reasonCode: 'MAKE_DISCONNECTED',
          lastError: 'Make disconnected',
        },
      });
    });
    return { connected: false };
  }
  async provision(storeId: string) {
    const c = await this.connection(storeId);
    await this.requireShopify(storeId);
    // Lease prevents duplicate scenario creation from double clicks / concurrent API replicas.
    const lease = await prisma.makeMetaConnection.updateMany({
      where: {
        storeId,
        revision: c.revision,
        OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: new Date() } }],
      },
      data: { syncLeaseUntil: new Date(Date.now() + 120_000) },
    });
    if (!lease.count)
      throw new AppError('A Make action is already running. Refresh shortly.', 409, 'MAKE_BUSY');
    try {
      for (const kind of ['insights', 'capi'] as const) {
        const field = kind === 'insights' ? 'insightsScenarioId' : 'capiScenarioId';
        if (c[field]) continue;
        const template = makeTemplate(kind);
        template.blueprint.name = `Metrico ${storeId} | Meta ${kind === 'capi' ? 'CAPI' : 'Insights'}`;
        // A previous create request can have succeeded even when its HTTP response timed out.
        // Recover that exact store-named draft before issuing another creation request.
        const found = await this.client(c).call(
          `/scenarios?teamId=${c.teamId}&name=${encodeURIComponent(template.blueprint.name)}&pg%5Blimit%5D=100`,
        );
        const existing = (Array.isArray(found.scenarios) ? found.scenarios : [])
          .map(object)
          .filter((s) => s.name === template.blueprint.name && s.teamId === c.teamId);
        if (existing.length > 1)
          throw new AppError(
            'Multiple copies of this store’s draft exist in Make. Keep one copy of each named Metrico scenario, then retry.',
            409,
            'MAKE_DUPLICATE_DRAFTS',
          );
        let id: number;
        if (existing.length === 1) id = z.number().int().positive().parse(existing[0]!.id);
        else {
          const result = await this.client(c).call('/scenarios?confirmed=true', 'POST', {
            teamId: c.teamId,
            blueprint: JSON.stringify(template.blueprint),
            metadata: template.metadata,
            scheduling: JSON.stringify(template.scheduling),
          });
          id = z.number().int().positive().parse(object(result.scenario).id);
        }
        const saved = await prisma.makeMetaConnection.updateMany({
          where: { storeId, revision: c.revision, apiTokenCiphertext: { not: null } },
          data: { [field]: id },
        });
        if (!saved.count) throw noConnection();
      }
    } finally {
      await prisma.makeMetaConnection.updateMany({
        where: { storeId, revision: c.revision },
        data: { syncLeaseUntil: null },
      });
    }
    return this.status(storeId);
  }
  async verifyScenario(c: MakeMetaConnection, kind: MakeKind) {
    const id = kind === 'insights' ? c.insightsScenarioId : c.capiScenarioId;
    if (!id)
      throw new AppError('Create both Make scenarios first.', 409, 'MAKE_SCENARIOS_REQUIRED');
    const client = this.client(c);
    const scenario = object((await client.call(`/scenarios/${id}`)).scenario);
    if (
      scenario.teamId !== c.teamId ||
      object(
        typeof scenario.scheduling === 'string'
          ? JSON.parse(scenario.scheduling)
          : scenario.scheduling,
      ).type !== 'on-demand'
    )
      throw new AppError(
        'Both scenarios must belong to your selected team and use on-demand scheduling.',
        409,
        'MAKE_SCENARIO_SCOPE',
      );
    const result = await client.call(`/scenarios/${id}/blueprint`);
    const binding = verifyBlueprint(kind, result.blueprint);
    const connection = object(
      (await client.call(`/connections/${binding.connectionId}`)).connection,
    );
    const expected = kind === 'insights' ? 'facebook' : 'facebook-business-extension';
    if (
      connection.teamId !== c.teamId ||
      connection.accountType !== expected ||
      (typeof connection.expire === 'string' && new Date(connection.expire) <= new Date())
    )
      throw new AppError(
        'Authorize a valid Meta connection owned by this Make team. Shared Metrico test credentials are never used.',
        409,
        'MAKE_META_CONNECTION_SCOPE',
      );
    return { ...binding, active: scenario.isActive === true };
  }
  async verify(storeId: string) {
    const c = await this.connection(storeId);
    await this.requireShopify(storeId);
    // These are configuration reads; no reporting or conversion module is executed.
    const insights = await this.verifyScenario(c, 'insights');
    const capi = await this.verifyScenario(c, 'capi');
    const changed = c.accountId !== insights.accountId || c.pixelId !== capi.pixelId;
    await prisma.$transaction(async (tx) => {
      if (changed)
        await tx.conversionDestination.updateMany({
          where: { storeId, configJson: { path: ['authSource'], equals: 'MAKE_CONNECTION' } },
          data: { status: 'DISABLED' },
        });
      const saved = await tx.makeMetaConnection.updateMany({
        where: { storeId, revision: c.revision, apiTokenCiphertext: { not: null } },
        data: {
          accountId: insights.accountId,
          pixelId: capi.pixelId,
          verifiedAt: new Date(),
          lastError: null,
          ...(changed
            ? {
                revision: randomUUID(),
                capiTestedAt: null,
                capiEnabled: false,
                reportingEnabled: false,
              }
            : {}),
        },
      });
      if (!saved.count) throw noConnection();
    });
    return this.status(storeId);
  }
  async settings(storeId: string, input: z.infer<typeof makeSettingsSchema>) {
    const c = await this.connection(storeId);
    await this.requireShopify(storeId);
    await billingService.requireAdProvider(storeId, 'META');
    if (!c.verifiedAt || !c.accountId || !c.pixelId)
      throw new AppError('Verify your own Meta assets first.', 409, 'MAKE_VERIFY_REQUIRED');
    if (input.capiEnabled && (!c.capiTestedAt || !input.overlapConfirmed))
      throw new AppError(
        'Pass a Meta Test Events check and confirm you have disabled other browser and server trackers for this pixel.',
        409,
        'MAKE_CAPI_TEST_REQUIRED',
      );
    await prisma.$transaction(async (tx) => {
      await tx.storeSubscription.updateMany({
        where: { storeId, essentialsAdProvider: null },
        data: { essentialsAdProvider: 'META' },
      });
      const saved = await tx.makeMetaConnection.updateMany({
        where: { storeId, revision: c.revision, apiTokenCiphertext: { not: null } },
        data: {
          reportingEnabled: input.reportingEnabled,
          capiEnabled: input.capiEnabled,
          funnelEvents: input.funnelEvents,
          dailyEventLimit: input.dailyEventLimit,
        },
      });
      if (!saved.count) throw noConnection();
      await tx.conversionDestination.upsert({
        where: {
          storeId_provider_externalId: { storeId, provider: 'META', externalId: c.pixelId! },
        },
        create: {
          storeId,
          provider: 'META',
          externalId: c.pixelId!,
          displayName: 'Meta via your Make workspace',
          status: input.capiEnabled ? 'ACTIVE' : 'DISABLED',
          configJson: {
            authSource: 'MAKE_CONNECTION',
            adAccountId: c.accountId,
            deliveryMode: 'LIVE',
            enhancedMatching: false,
            funnelEvents: input.funnelEvents,
            browserEvents: false,
            overlapPolicy: 'STRIDE_EXCLUSIVE',
          },
        },
        update: {
          status: input.capiEnabled ? 'ACTIVE' : 'DISABLED',
          accessTokenCiphertext: null,
          configJson: {
            authSource: 'MAKE_CONNECTION',
            adAccountId: c.accountId,
            deliveryMode: 'LIVE',
            enhancedMatching: false,
            funnelEvents: input.funnelEvents,
            browserEvents: false,
            overlapPolicy: 'STRIDE_EXCLUSIVE',
          },
        },
      });
    });
    return this.status(storeId);
  }
  async reserve(storeId: string, kind: 'insights' | 'capi', limit: number) {
    const day = new Date(new Date().toISOString().slice(0, 10));
    // One conditional UPSERT is atomic across every worker/API replica; failed/unknown calls
    // spend a slot too. A budget is an event/run limit, not a promise of exact Make credits.
    const rows =
      kind === 'insights'
        ? await prisma.$queryRaw<Array<{ storeId: string }>>`
      INSERT INTO "MakeMetaBudget" ("storeId","day","insightsAttempts") VALUES (${storeId}::uuid,${day},1)
      ON CONFLICT ("storeId","day") DO UPDATE SET "insightsAttempts"="MakeMetaBudget"."insightsAttempts"+1
      WHERE "MakeMetaBudget"."insightsAttempts" < ${limit} RETURNING "storeId"`
        : await prisma.$queryRaw<Array<{ storeId: string }>>`
      INSERT INTO "MakeMetaBudget" ("storeId","day","capiAttempts") VALUES (${storeId}::uuid,${day},1)
      ON CONFLICT ("storeId","day") DO UPDATE SET "capiAttempts"="MakeMetaBudget"."capiAttempts"+1
      WHERE "MakeMetaBudget"."capiAttempts" < ${limit} RETURNING "storeId"`;
    if (!rows.length)
      throw new AppError(
        'Your Make attempt limit for today has been reached. Requests resume tomorrow.',
        429,
        'MAKE_DAILY_LIMIT',
      );
  }
  async sync(storeId: string, manual = false) {
    const c = await this.connection(storeId);
    await this.requireShopify(storeId);
    if (!c.verifiedAt || !c.accountId || (!manual && !c.reportingEnabled))
      throw new AppError('Verify and enable reporting first.', 409, 'MAKE_VERIFY_REQUIRED');
    const now = new Date();
    const lease = await prisma.makeMetaConnection.updateMany({
      where: {
        storeId,
        revision: c.revision,
        AND: [
          { OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }] },
          manual
            ? {
                OR: [
                  { lastSyncAt: null },
                  { lastSyncAt: { lt: new Date(Date.now() - 3_600_000) } },
                ],
              }
            : { nextSyncAt: { lte: now } },
        ],
      },
      data: {
        syncLeaseUntil: new Date(Date.now() + 120_000),
        nextSyncAt: new Date(Date.now() + DAY),
      },
    });
    if (!lease.count)
      throw new AppError(
        'Reporting is already running or was refreshed recently. Try again later.',
        429,
        'MAKE_SYNC_COOLDOWN',
      );
    try {
      const bound = await this.verifyScenario(c, 'insights');
      if (bound.accountId !== c.accountId || !bound.active)
        throw new AppError(
          'Activate the verified on-demand Insights scenario in Make.',
          409,
          'MAKE_INSIGHTS_INACTIVE',
        );
      await this.reserve(storeId, 'insights', 3);
      const outputs = await this.client(c).run(c.insightsScenarioId!, {
        date_preset: c.lastSyncAt ? 'last_7d' : 'last_28d',
      });
      const observedAt = new Date(),
        rows = parseMakeReports(outputs, c.accountId, observedAt);
      await prisma.$transaction(
        async (tx) => {
          const keys = await tx.$queryRaw<
            Array<{ storeId: string }>
          >`SELECT "storeId" FROM "MakeMetaConnection" WHERE "storeId"=${storeId}::uuid AND "revision"=${c.revision}::uuid AND "apiTokenCiphertext" IS NOT NULL FOR UPDATE`;
          if (!keys.length) throw noConnection();
          const existing = await tx.makeMetaFact.findFirst({
            where: { storeId, accountId: c.accountId! },
            select: { currency: true },
          });
          if (existing && rows.some((r) => r.currency !== existing.currency))
            throw new AppError(
              'The account currency changed. Imported currencies cannot be mixed.',
              409,
              'MAKE_CURRENCY_CONFLICT',
            );
          for (const row of rows)
            await tx.makeMetaFact.upsert({
              where: {
                storeId_accountId_level_entityId_reportDate: {
                  storeId,
                  accountId: c.accountId!,
                  level: row.level,
                  entityId: row.entityId,
                  reportDate: row.reportDate,
                },
              },
              create: {
                storeId,
                accountId: c.accountId!,
                ...row,
                metrics: row.metrics as Prisma.InputJsonValue,
                observedAt,
              },
              update: { metrics: row.metrics as Prisma.InputJsonValue, observedAt },
            });
          await tx.makeMetaConnection.update({
            where: { storeId },
            data: {
              lastSyncAt: observedAt,
              syncLeaseUntil: null,
              lastError: rows.length
                ? null
                : 'Meta returned no report rows. No historical data was deleted or replaced with zero.',
            },
          });
        },
        { timeout: 30_000 },
      );
      return { savedRows: rows.length, ...(await this.status(storeId)) };
    } catch (error) {
      await prisma.makeMetaConnection.updateMany({
        where: { storeId, revision: c.revision },
        data: {
          syncLeaseUntil: null,
          lastError:
            error instanceof AppError
              ? error.message
              : 'Make synchronization failed. Inspect its execution history.',
        },
      });
      throw error;
    }
  }
  async processDue() {
    const stores = await prisma.makeMetaConnection.findMany({
      where: {
        apiTokenCiphertext: { not: null },
        reportingEnabled: true,
        nextSyncAt: { lte: new Date() },
        OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: new Date() } }],
      },
      select: { storeId: true },
      take: 5,
      orderBy: { nextSyncAt: 'asc' },
    });
    for (const s of stores) {
      try {
        await this.sync(s.storeId);
      } catch {
        /* Per-store failure/backoff is recorded; never log credentials or reports. */
      }
    }
    return { stores: stores.length };
  }
  async clearReports(storeId: string) {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "storeId" FROM "MakeMetaConnection" WHERE "storeId"=${storeId}::uuid FOR UPDATE`;
      await tx.makeMetaConnection.updateMany({
        where: { storeId },
        data: {
          revision: randomUUID(),
          reportingEnabled: false,
          syncLeaseUntil: null,
          lastSyncAt: null,
        },
      });
      await tx.makeMetaFact.deleteMany({ where: { storeId } });
    });
    return { deleted: true };
  }
}
export const makeMetaService = new MakeMetaService();
