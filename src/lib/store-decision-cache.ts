import { SyncReadCache } from './sync-read-cache.js';

// Results survive page refreshes, clock changes and process restarts. Only committed source-data
// changes advance the SQL revision. A provider returning unchanged data cannot expire analytics.
// Raise the version when the calculation changes, or stores keep the old answer until their data changes.
export const analyticsWorkspaceCachedReads = new SyncReadCache('analytics:workspace:v4');
export const dashboardCachedReads = new SyncReadCache('analytics:dashboard:v3');
export const intelligenceSnapshotCachedReads = new SyncReadCache('intelligence:snapshot:v2');

export async function invalidateStoreDecisionCaches(storeId: string): Promise<void> {
  await Promise.all([
    analyticsWorkspaceCachedReads.invalidate(storeId),
    dashboardCachedReads.invalidate(storeId),
    intelligenceSnapshotCachedReads.invalidate(storeId),
  ]);
  // Kept for existing ingestion callers. SQL source-change triggers handle invalidation atomically;
  // sync completion/failure and duplicate webhooks do not manufacture a new data revision.
}
