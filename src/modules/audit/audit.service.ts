import { z } from 'zod';

import { AppError } from '../../errors/app-error.js';
import { logger } from '../../lib/logger.js';
import { AUDIT_ACTIONS, AUDIT_CATEGORIES, type AuditAction } from './audit.catalogue.js';
import { redactMetadata } from './audit.redact.js';
import { auditRepository, type AuditRepository, type AuditRow } from './audit.repository.js';

export type AuditRecord = {
  storeId: string;
  action: AuditAction;
  /** The person who did it. Leave out for a worker or a Shopify webhook: the entry is then marked SYSTEM. */
  actorUserId?: string | null;
  summary?: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: unknown;
  /** A stable identity for the event, so a retried operation writes it once. */
  idempotencyKey?: string | null;
};

export const auditQuerySchema = z.object({
  category: z.enum(AUDIT_CATEGORIES).optional(),
  action: z.string().refine((value) => value in AUDIT_ACTIONS, 'Unknown audit action').optional(),
  actor: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

function encodeCursor(row: { createdAt: Date; id: string }) {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}
function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(iso ?? '');
  if (!id || Number.isNaN(createdAt.getTime()) || !z.string().uuid().safeParse(id).success) throw new AppError('Invalid cursor', 400, 'INVALID_CURSOR');
  return { createdAt, id };
}

export class AuditService {
  constructor(private readonly repository: Pick<AuditRepository, 'append' | 'actorLabel' | 'page'> = auditRepository) {}

  /** Writes one entry. Returns false when the idempotency key was already used. Throws if the write fails. */
  async record(entry: AuditRecord): Promise<boolean> {
    const definition = AUDIT_ACTIONS[entry.action];
    const actorUserId = entry.actorUserId ?? null;
    const actorLabel = actorUserId ? await this.repository.actorLabel(entry.storeId, actorUserId) : null;
    return this.repository.append({
      storeId: entry.storeId,
      action: entry.action,
      category: definition.category,
      actorKind: actorUserId ? 'USER' : 'SYSTEM',
      actorUserId,
      actorLabel,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ? entry.targetId.slice(0, 200) : null,
      summary: (entry.summary ?? definition.label).slice(0, 300),
      metadata: (redactMetadata(entry.metadata) as never) ?? null,
      idempotencyKey: entry.idempotencyKey ?? null,
    });
  }

  /** For a caller whose own work must not fail because the audit write did: the failure is logged, never thrown. */
  async recordQuietly(entry: AuditRecord): Promise<void> {
    try {
      await this.record(entry);
    } catch (error) {
      logger.error({ action: entry.action, storeId: entry.storeId, error: error instanceof Error ? error.message : String(error) }, 'Audit entry was not written');
    }
  }

  async list(storeId: string, query: AuditQuery) {
    const rows = await this.repository.page(storeId, {
      ...(query.category ? { category: query.category } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actor ? { actorUserId: query.actor } : {}),
      ...(query.from ? { from: query.from } : {}),
      ...(query.to ? { to: query.to } : {}),
      ...(query.cursor ? { before: decodeCursor(query.cursor) } : {}),
    }, query.limit + 1);
    const items = rows.slice(0, query.limit);
    return {
      items: items.map(present),
      nextCursor: rows.length > query.limit ? encodeCursor(items[items.length - 1]!) : null,
    };
  }

  /** The catalogue, so a screen can offer filters without hard-coding the action list. */
  catalogue() {
    return {
      categories: [...AUDIT_CATEGORIES],
      actions: Object.entries(AUDIT_ACTIONS).map(([action, d]) => ({ action, category: d.category, label: d.label })),
    };
  }
}

function present(row: AuditRow) {
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    action: row.action,
    category: row.category,
    summary: row.summary,
    actor: { kind: row.actorKind, userId: row.actorUserId, label: row.actorLabel },
    target: row.targetType || row.targetId ? { type: row.targetType, id: row.targetId } : null,
    metadata: row.metadata ?? null,
  };
}

export const auditService = new AuditService();
