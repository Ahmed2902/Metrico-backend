import { adSpendState, unifiedAdvertisingService } from '../../advertising/index.js';
import { featureFlagService } from '../../feature-flags/index.js';

/** Part of the key of every stored answer that holds the overview: a channel that stopped changes it without any new data. */
export type ReadAdSpendState = (storeId: string) => Promise<string>;
export const currentAdSpendState: ReadAdSpendState = (storeId) => adSpendState({ advertising: unifiedAdvertisingService, flags: featureFlagService }, storeId, new Date());
