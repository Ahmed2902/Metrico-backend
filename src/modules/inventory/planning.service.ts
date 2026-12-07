import { AppError } from '../../errors/app-error.js';
import {
  overrideInputSchema,
  resolvePlanning,
  type OverrideInput,
  type OverrideValues,
  type PlanningHistoryQuery,
  type ResolvedPlanning,
  type StoreDefaults,
} from './planning.model.js';
import { PlanningRepository, type OverrideRow } from './planning.repository.js';

export const PLANNING_BRAIN_OVERRIDES_SHOWN = 30;
const ORDER = 'A variant setting beats its product setting, which beats the store default. Each field is resolved on its own.';

/**
 * Lead time, safety buffer and supplier for the store and for single products or variants (AHM-198). One service behind
 * REST, MCP and the Brain context. Store defaults are written by the existing intelligence planning settings route
 * (one store of truth); this service reads them and owns the product and variant overrides.
 */
export class PlanningService {
  constructor(private readonly repository: Pick<PlanningRepository, 'storeDefaults' | 'target' | 'overrides' | 'overridesFor' | 'save' | 'remove' | 'history'> = new PlanningRepository()) {}

  private async defaults(storeId: string): Promise<StoreDefaults & { slowMovingDays: number; reviewedAt: Date | null }> {
    const s = await this.repository.storeDefaults(storeId);
    if (!s) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return {
      leadTimeDays: s.inventoryRestockLeadTimeDays,
      safetyBufferDays: s.inventorySafetyBufferDays,
      supplierName: s.inventoryDefaultSupplier,
      lowStockThreshold: s.inventoryLowStockThreshold,
      slowMovingDays: s.inventorySlowMovingDays,
      merchantConfirmed: s.inventoryReviewedAt !== null,
      reviewedAt: s.inventoryReviewedAt,
    };
  }

  /** Stock with more days of cover than this is slow-moving (AHM-200). */
  async slowMovingDays(storeId: string) {
    return (await this.defaults(storeId)).slowMovingDays;
  }

  private shape(row: OverrideRow) {
    return {
      id: row.id,
      scope: row.variantId ? ('VARIANT' as const) : ('PRODUCT' as const),
      productId: row.productId,
      variantId: row.variantId,
      productTitle: row.productTitle,
      variantTitle: row.variantTitle,
      leadTimeDays: row.leadTimeDays,
      safetyBufferDays: row.safetyBufferDays,
      supplierName: row.supplierName,
      updatedAt: row.updatedAt,
    };
  }

  /** Store defaults and every override. */
  async settings(storeId: string) {
    const [defaults, overrides] = await Promise.all([this.defaults(storeId), this.repository.overrides(storeId)]);
    return { defaults, overrides: overrides.map((o) => this.shape(o)), resolutionOrder: ORDER };
  }

  /** What applies to one variant, and where each value comes from. */
  async resolve(storeId: string, variantId: string) {
    const target = await this.repository.target(storeId, { variantId });
    if (!target) throw new AppError('Variant not found', 404, 'INVENTORY_VARIANT_NOT_FOUND');
    const resolved = (await this.resolveMany(storeId, [{ variantId, productId: target.productId }])).get(variantId)!;
    return { variantId, productId: target.productId, productTitle: target.productTitle, variantTitle: target.variantTitle, planning: resolved, resolutionOrder: ORDER };
  }

  /** For the forecast: the resolved values of many variants in one read. */
  async resolveMany(storeId: string, refs: Array<{ variantId: string; productId: string }>): Promise<Map<string, ResolvedPlanning>> {
    const defaults = await this.defaults(storeId);
    const rows = refs.length === 0 ? [] : await this.repository.overridesFor(storeId, [...new Set(refs.map((r) => r.productId))], refs.map((r) => r.variantId));
    const byProduct = new Map<string, OverrideValues>();
    const byVariant = new Map<string, OverrideValues>();
    for (const r of rows) {
      const values = { leadTimeDays: r.leadTimeDays, safetyBufferDays: r.safetyBufferDays, supplierName: r.supplierName };
      if (r.variantId) byVariant.set(r.variantId, values);
      else if (r.productId) byProduct.set(r.productId, values);
    }
    return new Map(refs.map((r) => [r.variantId, resolvePlanning(defaults, byProduct.get(r.productId) ?? null, byVariant.get(r.variantId) ?? null)]));
  }

  /** Owner/admin change to one product or variant. A field left out is unchanged; null follows the next level up. */
  async setOverride(storeId: string, userId: string | null, rawInput: unknown) {
    const parsed = overrideInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new AppError(parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '), 400, 'INVENTORY_PLANNING_INVALID');
    const input: OverrideInput = parsed.data;
    const target = input.variantId ? { variantId: input.variantId } : { productId: input.productId! };
    const found = await this.repository.target(storeId, target);
    if (!found) throw new AppError(input.variantId ? 'Variant not found' : 'Product not found', 404, 'INVENTORY_PLANNING_TARGET_NOT_FOUND');
    const saved = await this.repository.save(storeId, userId, target, input);
    return {
      ...found,
      scope: input.variantId ? ('VARIANT' as const) : ('PRODUCT' as const),
      override: saved.values,
      changed: saved.changed,
      // Cleared means the product or variant now follows the next level up.
      cleared: saved.values === null,
    };
  }

  async removeOverride(storeId: string, userId: string | null, overrideId: string) {
    const removed = await this.repository.remove(storeId, userId, overrideId);
    if (!removed) throw new AppError('Override not found', 404, 'INVENTORY_PLANNING_OVERRIDE_NOT_FOUND');
    return { removed: true };
  }

  async history(storeId: string, query: PlanningHistoryQuery) {
    const { total, rows } = await this.repository.history(storeId, query.limit, query.page);
    return { total, page: query.page, limit: query.limit, items: rows };
  }

  /** The Brain's linked section: store defaults, supplier lead times and what is overridden. Cut to a small, stated size. */
  async brainSection(storeId: string) {
    const { defaults, overrides, resolutionOrder } = await this.settings(storeId);
    return {
      leadTimeDays: defaults.leadTimeDays,
      safetyBufferDays: defaults.safetyBufferDays,
      defaultSupplier: defaults.supplierName,
      lowStockThreshold: defaults.lowStockThreshold,
      slowMovingDays: defaults.slowMovingDays,
      merchantConfirmed: defaults.merchantConfirmed,
      note: defaults.merchantConfirmed ? null : 'The merchant has not saved their own lead time and safety buffer yet. These are Metrico starting values, not the merchant’s supplier terms. Say so and do not present them as the merchant’s.',
      overrides: overrides.slice(0, PLANNING_BRAIN_OVERRIDES_SHOWN).map((o) => ({
        scope: o.scope,
        productId: o.productId,
        variantId: o.variantId,
        product: o.productTitle,
        variant: o.variantTitle,
        leadTimeDays: o.leadTimeDays,
        safetyBufferDays: o.safetyBufferDays,
        supplier: o.supplierName,
      })),
      ...(overrides.length > PLANNING_BRAIN_OVERRIDES_SHOWN ? { more: { shown: PLANNING_BRAIN_OVERRIDES_SHOWN, total: overrides.length, hint: 'Use metrico_get_inventory with view=planning to read the rest.' } } : {}),
      resolutionOrder,
    };
  }
}

export const planningService = new PlanningService();
