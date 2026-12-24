import type { RequestHandler } from 'express';

import { logger } from '../../lib/logger.js';
import { matchRule } from './audit.catalogue.js';
import { auditService } from './audit.service.js';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** `req.path` is still percent-encoded, so an Arabic gateway key would be stored unreadable. */
const decoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Mounted once, on `/v1/stores/:storeId`. After a write finishes with a 2xx status, a rule in the catalogue that matches it
 * writes the audit entry. A refused or failed request writes nothing, and a failed audit write never changes the response, which
 * has already been sent.
 */
export const recordAudit: RequestHandler = (req, res, next) => {
  if (!WRITES.has(req.method)) return next();
  const path = req.path;
  const method = req.method;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
  const retryKey = req.header('idempotency-key')?.slice(0, 120) ?? null;

  res.on('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return;
    const found = matchRule(method, path);
    const storeId = req.context?.storeId;
    if (!found || !storeId) return;
    const { rule, groups } = found;
    const picked = Object.fromEntries((rule.pick ?? []).filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
    void auditService
      .record({
        storeId,
        action: rule.action,
        actorUserId: req.context.userId ?? null,
        summary: rule.summary({ groups, body }),
        targetType: rule.target?.type ?? null,
        targetId: rule.target ? decoded(groups[rule.target.group] ?? '') || null : null,
        metadata: Object.keys(picked).length > 0 ? picked : null,
        idempotencyKey: retryKey ? `${method}:${path}:${retryKey}` : null,
      })
      .catch((error: unknown) => logger.error({ action: rule.action, storeId, error: error instanceof Error ? error.message : String(error) }, 'Audit entry was not written'));
  });
  next();
};
