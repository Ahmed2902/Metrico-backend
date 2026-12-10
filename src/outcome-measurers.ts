import { adsOutcomeMeasurer } from './modules/ads/index.js';
import { findingOutcomeService } from './modules/intelligence/index.js';
import { inventoryOutcomeMeasurer } from './modules/inventory/index.js';

/**
 * Where the numbers behind "did the advice work" are read (AHM-254). Ads and inventory sit above the intelligence layer, so they
 * register here. Both processes import this: the API takes the baseline when a decision is marked Done, the worker reviews it later.
 */
findingOutcomeService.registerMeasurer(adsOutcomeMeasurer).registerMeasurer(inventoryOutcomeMeasurer);
