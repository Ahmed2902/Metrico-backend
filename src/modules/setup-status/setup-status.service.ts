import { AppError } from '../../errors/app-error.js';
import { costService, paymentFeeService, shippingCostService } from '../costs/index.js';
import { setupStatusRepository, type SetupStatusRepository } from './setup-status.repository.js';

export const SETUP_STEPS = ['first_sync', 'shipping_source', 'payment_fees', 'cost_coverage', 'brain_basics', 'ad_platform', 'courier', 'ai_client'] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number];

/** Share of units with a known product cost at which the step counts as done. */
export const COVERAGE_THRESHOLD = 0.8;
/** The Brain sections that make up "basics": what the Advisor ranks by, and how the merchant's AI should sound. */
export const BRAIN_BASICS = ['GOALS', 'BRAND_VOICE'] as const;
const WINDOW_DAYS = 90;

/**
 * DONE: finished. TODO: the merchant has something to do. WAITING: cannot be judged yet, `reason` says what it waits for.
 * SKIPPED: the merchant chose to leave it. A step that cannot be judged is never reported as done or as 0%.
 */
export type SetupStatus = 'DONE' | 'TODO' | 'WAITING' | 'SKIPPED';

interface StepCheck {
  status: 'DONE' | 'TODO' | 'WAITING';
  reason: string | null;
  progress?: { have: number; total: number } | null;
}

const META: Record<SetupStepId, { title: string; description: string; required: boolean; skippable: boolean; target: string }> = {
  first_sync: { title: 'Sync your Shopify store', description: 'Metrico reads your orders, products and customers once, then keeps them current.', required: true, skippable: false, target: 'connections.shopify' },
  shipping_source: { title: 'Choose where shipping cost comes from', description: 'Courier fees, the shipping you charge, or your own rule.', required: true, skippable: true, target: 'settings.shipping' },
  payment_fees: { title: 'Set payment fees for each gateway', description: 'Shopify Payments fees are read from Shopify. Other gateways need a percentage and a fixed fee.', required: true, skippable: true, target: 'settings.payment-fees' },
  cost_coverage: { title: 'Add product costs', description: 'Profit is only as good as the product costs behind it.', required: true, skippable: true, target: 'settings.costs' },
  brain_basics: { title: 'Fill in the Business Brain basics', description: 'Your goals and brand voice. The Advisor and your AI use them.', required: true, skippable: true, target: 'brain' },
  ad_platform: { title: 'Connect an ad platform', description: 'Meta, TikTok or Google Ads, read-only.', required: true, skippable: true, target: 'connections.ads' },
  courier: { title: 'Connect a courier', description: 'Optional. Adds courier-confirmed delivery, refusals and fees.', required: false, skippable: true, target: 'connections.courier' },
  ai_client: { title: 'Connect your AI', description: 'Claude, ChatGPT, Cursor or Codex can read your store through Metrico.', required: true, skippable: true, target: 'connections.ai' },
};

export class SetupStatusService {
  constructor(
    private readonly repository: SetupStatusRepository = setupStatusRepository,
    private readonly now: () => Date = () => new Date(),
    private readonly costs = { shipping: shippingCostService, fees: paymentFeeService, cogs: costService },
  ) {}

  async read(storeId: string) {
    const now = this.now();
    const [shopify, skipped] = await Promise.all([this.repository.shopify(storeId), this.repository.skipped(storeId)]);
    const synced = shopify?.status === 'ACTIVE' && (shopify.lastFinishedRunAt !== null || shopify.lastSyncedAt !== null);

    const checks: Record<SetupStepId, () => Promise<StepCheck>> = {
      first_sync: async () => {
        if (!shopify || shopify.status !== 'ACTIVE') return { status: 'TODO', reason: 'Shopify is not connected.' };
        return synced ? { status: 'DONE', reason: null } : { status: 'WAITING', reason: 'The first sync is still running.' };
      },
      shipping_source: async () => ((await this.costs.shipping.getSetting(storeId)).confirmed ? { status: 'DONE', reason: null } : { status: 'TODO', reason: 'No shipping source chosen yet. Until you choose, the Shopify shipping charge is assumed.' }),
      payment_fees: async () => {
        if (!synced) return { status: 'WAITING', reason: 'Waiting for your first sync to see which gateways your orders use.' };
        const { gateways } = await this.costs.fees.gateways(storeId, { days: WINDOW_DAYS });
        if (gateways.length === 0) return { status: 'WAITING', reason: 'No orders in the last 90 days, so no gateways to set fees for.' };
        const covered = gateways.filter((g) => g.hasRule || g.actualFeesApply).length;
        return { status: covered === gateways.length ? 'DONE' : 'TODO', reason: covered === gateways.length ? null : `${gateways.length - covered} of ${gateways.length} gateways have no fee rule, so their fees are Unknown.`, progress: { have: covered, total: gateways.length } };
      },
      cost_coverage: async () => {
        if (!synced) return { status: 'WAITING', reason: 'Waiting for your first sync to see your products.' };
        const coverage = await this.costs.cogs.coverage(storeId, { days: 30 });
        if (coverage.unitCoverage === null) return { status: 'WAITING', reason: 'No orders in the last 30 days to check product costs against.' };
        const done = coverage.unitCoverage >= COVERAGE_THRESHOLD;
        return { status: done ? 'DONE' : 'TODO', reason: done ? null : `Product costs are known for ${Math.round(coverage.unitCoverage * 100)}% of units sold in the last 30 days. ${Math.round(COVERAGE_THRESHOLD * 100)}% is the target.`, progress: { have: coverage.unitsKnown, total: coverage.units } };
      },
      brain_basics: async () => {
        const written = await this.repository.brainSectionsWritten(storeId);
        const have = BRAIN_BASICS.filter((s) => written.has(s));
        return have.length === BRAIN_BASICS.length ? { status: 'DONE', reason: null, progress: { have: have.length, total: BRAIN_BASICS.length } } : { status: 'TODO', reason: `Still to fill in: ${BRAIN_BASICS.filter((s) => !written.has(s)).map((s) => s.toLowerCase().replace('_', ' ')).join(', ')}.`, progress: { have: have.length, total: BRAIN_BASICS.length } };
      },
      ad_platform: async () => {
        const platforms = await this.repository.activeAdPlatforms(storeId);
        return platforms.length > 0 ? { status: 'DONE', reason: null } : { status: 'TODO', reason: 'No ad platform is connected.' };
      },
      courier: async () => ((await this.repository.activeCouriers(storeId)) > 0 ? { status: 'DONE', reason: null } : { status: 'TODO', reason: 'No courier is connected. Delivery numbers will say "Connect a courier to see this".' }),
      ai_client: async () => ((await this.repository.aiClients(storeId, now)) > 0 ? { status: 'DONE', reason: null } : { status: 'TODO', reason: 'No AI client has been connected.' }),
    };

    const steps = await Promise.all(
      SETUP_STEPS.map(async (id) => {
        const check = await checks[id]();
        const wasSkipped = skipped.has(id) && check.status !== 'DONE';
        return { id, ...META[id], status: (wasSkipped ? 'SKIPPED' : check.status) as SetupStatus, reason: wasSkipped ? 'You chose to skip this.' : check.reason, progress: check.progress ?? null };
      }),
    );
    const outstanding = steps.filter((s) => s.required && (s.status === 'TODO' || s.status === 'WAITING')).map((s) => s.id);
    return { complete: outstanding.length === 0, outstanding, steps };
  }

  async skip(storeId: string, step: SetupStepId, userId: string | null) {
    if (!META[step].skippable) throw new AppError('This step cannot be skipped.', 422, 'SETUP_STEP_NOT_SKIPPABLE');
    await this.repository.skip(storeId, step, userId);
    return this.read(storeId);
  }

  async unskip(storeId: string, step: SetupStepId) {
    await this.repository.unskip(storeId, step);
    return this.read(storeId);
  }
}

export const setupStatusService = new SetupStatusService();
