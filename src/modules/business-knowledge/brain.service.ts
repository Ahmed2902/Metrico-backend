import { randomUUID } from 'node:crypto';

import { AppError } from '../../errors/app-error.js';
import { BrainConflictError, BrainRepository } from './brain.repository.js';
import { adLibraryUrl, countryFromTimezone } from './competitor-links.js';
import { BRAIN_SECTIONS, LIMITS, SECTION_SLUGS, emptyValue, sectionSchemas, type BrainSection } from './brain.schema.js';

type Item = { id?: string } & Record<string, unknown>;
interface Note extends Record<string, unknown> {
  id: string;
  text: string;
  authorUserId: string | null;
  authorName: string | null;
  createdAt: string;
}

/** Merchant-written Business Brain context (AHM-174). Read by any member; written by owners and admins (enforced by the route). */
export class BrainService {
  constructor(
    private readonly repository: BrainRepository = new BrainRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async store(storeId: string) {
    const store = await this.repository.storeInfo(storeId);
    if (!store) throw new AppError('Store not found', 404, 'STORE_NOT_FOUND');
    return store;
  }

  async read(storeId: string) {
    const store = await this.store(storeId);
    const rows = new Map((await this.repository.list(storeId)).map((r) => [r.section, r]));
    const sections = Object.fromEntries(
      BRAIN_SECTIONS.map((section) => {
        const row = rows.get(section);
        const value = row?.value ?? emptyValue[section];
        const base = { slug: SECTION_SLUGS[section], value, version: row?.version ?? 0, updatedAt: row?.updatedAt ?? null, updatedByUserId: row?.updatedByUserId ?? null };
        // Meta Ad Library links are built on read from the competitor, never stored and never fetched (AHM-305). They sit beside the value so a read value can be sent back unchanged.
        if (section !== 'COMPETITORS') return [section, base];
        const country = countryFromTimezone(store.ianaTimezone);
        const items = ((value as { items?: Array<{ id?: string; name: string; facebookPageId?: string }> }).items ?? []);
        return [section, { ...base, adLibraryLinks: items.map((c) => ({ id: c.id ?? null, name: c.name, url: adLibraryUrl({ name: c.name, pageId: c.facebookPageId }, country) })) }];
      }),
    );
    return { currencyCode: store.currencyCode, timeZone: store.ianaTimezone, sections, limits: LIMITS };
  }

  async update(storeId: string, userId: string | null, section: BrainSection, rawValue: unknown, expectedVersion?: number) {
    await this.store(storeId);
    const parsed = sectionSchemas[section].safeParse(rawValue);
    if (!parsed.success) throw new AppError(parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '), 400, 'BRAIN_INVALID_VALUE');
    const value = parsed.data as Record<string, unknown>;

    if (section === 'PRODUCT_FACTS') {
      const items = (value.items as Array<{ productId: string }>) ?? [];
      const ids = [...new Set(items.map((i) => i.productId))];
      const known = await this.repository.productsInStore(storeId, ids);
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length > 0) throw new AppError('Some products are not in this store', 400, 'BRAIN_PRODUCT_NOT_FOUND');
      if (ids.length !== items.length) throw new AppError('A product can have one entry', 400, 'BRAIN_DUPLICATE_PRODUCT');
    }
    const authorName = section === 'NOTES' && userId ? await this.repository.userName(userId) : null;

    try {
      const { row, changed } = await this.repository.save(storeId, section, userId, expectedVersion, (current) => {
        if (Array.isArray(value.items)) {
          // Items keep their ids; new ones get one. Notes also keep the original author and date.
          const existing = new Map(((current?.value as { items?: Item[] } | null)?.items ?? []).map((i) => [i.id as string, i]));
          const items = (value.items as Item[]).map((item) => {
            const previous = item.id ? existing.get(item.id) : undefined;
            if (section === 'NOTES') {
              const prev = previous as Note | undefined;
              return {
                id: prev?.id ?? randomUUID(),
                text: item.text as string,
                authorUserId: prev ? prev.authorUserId : userId,
                authorName: prev ? prev.authorName : authorName,
                createdAt: prev ? prev.createdAt : this.now().toISOString(),
              };
            }
            return { ...item, id: previous ? item.id : randomUUID() };
          });
          return { ...value, items };
        }
        return value;
      });
      return { section, slug: SECTION_SLUGS[section], value: row.value, version: row.version, updatedAt: row.updatedAt, updatedByUserId: row.updatedByUserId, changed };
    } catch (error) {
      if (error instanceof BrainConflictError) throw new AppError(`This section changed since you opened it (now version ${error.currentVersion}). Reload and try again.`, 409, 'BRAIN_VERSION_CONFLICT');
      throw error;
    }
  }

  async history(storeId: string, section: BrainSection, limit: number) {
    await this.store(storeId);
    return { section, slug: SECTION_SLUGS[section], versions: await this.repository.history(storeId, section, limit) };
  }
}

export const brainService = new BrainService();
