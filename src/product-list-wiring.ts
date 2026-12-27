import type { ReadCourierSales } from './lib/closed-parcels.js';
import { adsService, breakEvenService } from './modules/ads/index.js';
import { productLeaderboardService } from './modules/analytics/index.js';
import { returnsService } from './modules/costs/index.js';
import { moneyService } from './modules/business-performance/index.js';
import { unifiedProductAdsService } from './modules/intelligence/index.js';
import { productStockService } from './modules/inventory/index.js';

const courierSales: ReadCourierSales = (storeId, from, to) => moneyService.courierSales(storeId, from, to);

// The Products list shows break-even ROAS and stock (AHM-310), and counts sales as Money does (docs/COURIER_PROFIT.md). So do the
// products with their ads, the sales from ads by product and the products of the returns report. All of it comes from modules that depend on those, so it is
// handed in here, at the composition root, instead of being imported by them.
productLeaderboardService.useEnrichment({ breakEven: breakEvenService, stock: productStockService, courierSales });
unifiedProductAdsService.useCourierSales(courierSales);
returnsService.useCourierSales(courierSales);
adsService.useCourierSales(courierSales);
