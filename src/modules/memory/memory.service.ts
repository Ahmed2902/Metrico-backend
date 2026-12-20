import { AppError } from '../../errors/app-error.js';
import { featureFlagService } from '../feature-flags/index.js';
import { MemoryRepository } from './memory.repository.js';
import { looksSensitive, type MemoryCreateInput, type MemoryListInput, type MemoryUpdateInput } from './memory.schema.js';

export const MEMORY_AI_WRITE_KEY = 'memory-ai-write';

type Row = Awaited<ReturnType<MemoryRepository['create']>>;
const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

export function toMemoryItem(row: Row) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    source: row.source,
    sourceClient: row.sourceClient,
    related: row.relatedType || row.relatedId || row.relatedLabel ? { type: row.relatedType, id: row.relatedId, label: row.relatedLabel } : null,
    occurredOn: day(row.occurredOn),
    followUpOn: day(row.followUpOn),
    archived: row.archivedAt !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type MemoryActor = { source: 'USER'; userId: string } | { source: 'AI'; userId: string; client: string | null };

function refuseSensitive(...texts: Array<string | undefined>) {
  if (looksSensitive(...texts)) {
    throw new AppError(
      'Memory keeps plain business notes only. Remove card numbers, email addresses, passwords and tokens.',
      422,
      'MEMORY_SENSITIVE_TEXT',
    );
  }
}

export class MemoryService {
  constructor(private readonly repository = new MemoryRepository()) {}

  async list(storeId: string, input: MemoryListInput) {
    const { items, total } = await this.repository.list(storeId, input);
    return { items: items.map(toMemoryItem), total, aiWriteEnabled: await featureFlagService.isEnabled(storeId, MEMORY_AI_WRITE_KEY) };
  }

  /** An AI client may write only when the owner has switched that on for the store. */
  async requireAiWrite(storeId: string) {
    if (!(await featureFlagService.isEnabled(storeId, MEMORY_AI_WRITE_KEY))) {
      throw new AppError(
        'Saving to Metrico memory is switched off for this store. The owner can turn it on in Brain > Memory.',
        403,
        'MEMORY_AI_WRITE_DISABLED',
      );
    }
  }

  async create(storeId: string, input: MemoryCreateInput, actor: MemoryActor) {
    refuseSensitive(input.title, input.body, input.relatedLabel);
    if (actor.source === 'AI') await this.requireAiWrite(storeId);
    const row = await this.repository.create(storeId, input, {
      source: actor.source,
      userId: actor.userId,
      client: actor.source === 'AI' ? actor.client : null,
    });
    return toMemoryItem(row);
  }

  async update(storeId: string, id: string, input: MemoryUpdateInput, actor: MemoryActor) {
    refuseSensitive(input.title, input.body, input.relatedLabel);
    if (actor.source === 'AI') await this.requireAiWrite(storeId);
    const row = await this.repository.update(storeId, id, input);
    if (!row) throw new AppError('Memory not found', 404, 'MEMORY_NOT_FOUND');
    return toMemoryItem(row);
  }

  /** The person can delete for good. An AI client can only archive (it stays in the list under Archived and can be restored). */
  async remove(storeId: string, id: string) {
    if (!(await this.repository.remove(storeId, id))) throw new AppError('Memory not found', 404, 'MEMORY_NOT_FOUND');
    return { deleted: true };
  }

  async archiveByAi(storeId: string, id: string) {
    await this.requireAiWrite(storeId);
    const row = await this.repository.update(storeId, id, { archived: true });
    if (!row) throw new AppError('Memory not found', 404, 'MEMORY_NOT_FOUND');
    return toMemoryItem(row);
  }
}

export const memoryService = new MemoryService();
