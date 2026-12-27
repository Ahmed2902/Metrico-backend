import { z } from 'zod';

/**
 * Progress of one history import, kept in `CourierConnection.settings.historyImport`. It survives a restart because
 * every page is checkpointed before the next is asked for. `kind` HISTORY is the first backfill; GAP is the window
 * between the last sync and a reconnect.
 */
export const historyImportSchema = z.object({
  kind: z.enum(['HISTORY', 'GAP']),
  status: z.enum(['RUNNING', 'PAUSED', 'COMPLETED', 'UNSUPPORTED', 'FAILED', 'STOPPED']),
  from: z.string(),
  to: z.string(),
  nextPage: z.number().int().min(0),
  imported: z.number().int().min(0),
  skipped: z.number().int().min(0),
  pages: z.number().int().min(0),
  startedAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().optional(),
  pausedUntil: z.string().optional(),
  pauseReason: z.enum(['BUDGET', 'PROVIDER']).optional(),
  failures: z.number().int().min(0).default(0),
  error: z.string().optional(),
  /** A gap that began while an import was running; it starts once this one ends. */
  queuedGapFrom: z.string().optional(),
  leaseUntil: z.string().optional(),
  lastPageFirstId: z.string().optional(),
});

export type HistoryImportState = z.infer<typeof historyImportSchema>;

export function parseHistoryImport(value: unknown): HistoryImportState | null {
  const parsed = historyImportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** What the merchant sees. No lease, no raw error text, no internals. */
export type PublicHistoryImport = {
  kind: HistoryImportState['kind'];
  status: HistoryImportState['status'];
  from: string;
  to: string;
  imported: number;
  skipped: number;
  pages: number;
  startedAt: string;
  completedAt: string | null;
  pausedUntil: string | null;
  pauseReason: 'BUDGET' | 'PROVIDER' | null;
};

export function publicHistoryImport(state: HistoryImportState | null): PublicHistoryImport | null {
  if (!state) return null;
  return {
    kind: state.kind,
    status: state.status,
    from: state.from,
    to: state.to,
    imported: state.imported,
    skipped: state.skipped,
    pages: state.pages,
    startedAt: state.startedAt,
    completedAt: state.completedAt ?? null,
    pausedUntil: state.status === 'PAUSED' ? (state.pausedUntil ?? null) : null,
    pauseReason: state.status === 'PAUSED' ? (state.pauseReason ?? null) : null,
  };
}
