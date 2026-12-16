import { breakEvenService } from './modules/ads/index.js';
import { productLeaderboardService } from './modules/analytics/index.js';
import { productStockService } from './modules/inventory/index.js';

// The Products list shows break-even ROAS and stock (AHM-310). Both come from modules that depend on analytics, so they are
// handed in here, at the composition root, instead of being imported by the analytics module.
productLeaderboardService.useEnrichment({ breakEven: breakEvenService, stock: productStockService });
