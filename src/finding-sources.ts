// The product findings read the Products list, so the worker needs what the list is handed too, not only the API.
import './product-list-wiring.js';
import { adFundsFindingSource, adsDecisionFindingSource, adviceTrustService } from './modules/ads/index.js';
import { adsTrendFindingSource, productFindingSource } from './modules/analytics/index.js';
import { urgentFindingSource } from './modules/business-alerts/index.js';
import { cashFindingSource, discountFindingSource, moneyFindingSource, monthTargetFindingSource, priceChangeFindingSource } from './modules/business-performance/index.js';
import { bundleFindingSource } from './modules/commerce/index.js';
import { courierFeeFindingSource, expenseFindingSource } from './modules/costs/index.js';
import { creativeFindingSource } from './modules/creatives/index.js';
import { customerFindingSource } from './modules/customers/index.js';
import { deliveryHealthFindingSource, deliveryHealthService } from './modules/delivery-health/index.js';
import { findingsService } from './modules/intelligence/index.js';
import { courierProductFindingSource, returnFindingSource } from './modules/shipments/index.js';
import { inventoryFindingSource, purchaseFindingSource } from './modules/inventory/index.js';
import { stockAdsFindingSource } from './modules/stock-ads/index.js';
import { funnelChainFindingSource, storefrontFindingSource } from './modules/storefront/index.js';

/**
 * Where the finding sources that sit above the intelligence layer plug in. The worker generates findings daily and the demo
 * dataset generates them once when it is seeded, so both processes import this file.
 */
// Money findings read the Money in & out statement, which lives above the intelligence layer, so they plug in here.
findingsService.registerSource(moneyFindingSource);
// The month heading below the sales target the merchant set, from the pace the Home card shows.
findingsService.registerSource(monthTargetFindingSource);
// Products sold below their cost, refunded far more than the others, or in stock and no longer selling.
findingsService.registerSource(productFindingSource);
// Two products often bought in one order, while many buyers of the first leave without the second.
findingsService.registerSource(bundleFindingSource);
// Discount codes that cost more than the sale earns, from orders that used one code (AHM-255).
findingsService.registerSource(discountFindingSource);
// Cash going below zero or below the merchant's own level, from the cash forecast and the balance they entered.
findingsService.registerSource(cashFindingSource);
// A price change after which a variant makes less profit a day, while it still sells at that price.
findingsService.registerSource(priceChangeFindingSource);
// Four-week ad channel trends from the daily series the Ads graphs read (AHM-247).
findingsService.registerSource(adsTrendFindingSource);
// Cut / scale / stop decisions per campaign from break-even and what the pixel credits (AHM-251).
// Delivery health imports from ads, so the ad advice gate gets its reader here rather than importing it (AHM-255).
adviceTrustService.useDeliveryHealth(deliveryHealthService);
findingsService.registerSource(adsDecisionFindingSource);
// Ad accounts about to run out of balance or spending limit (AHM-298).
findingsService.registerSource(adFundsFindingSource);
findingsService.registerSource(customerFindingSource);
findingsService.registerSource(deliveryHealthFindingSource);
findingsService.registerSource(storefrontFindingSource);
findingsService.registerSource(funnelChainFindingSource);
// Stock-risk and slow-moving findings from the forecast and valuation (AHM-201); also stores each day's forecast for the trend (AHM-199).
findingsService.registerSource(inventoryFindingSource);
// Supplier payments due within a week or late, from the merchant's own stock purchases.
findingsService.registerSource(purchaseFindingSource);
// Payments of expenses that the merchant marks by hand and that are past their day (AHM-324).
findingsService.registerSource(expenseFindingSource);
// Products the courier brings back far more often than the store average (AHM-266).
findingsService.registerSource(courierProductFindingSource);
// A rising share of wrong addresses, and an area that sends back far more parcels than the store average (AHM-311).
findingsService.registerSource(returnFindingSource);
// Courier charges above the merchant's expected rates (AHM-275).
findingsService.registerSource(courierFeeFindingSource);
// Stock read with ad spend: raises blocked by stock, spend on products about to run out, and ads for overstock (AHM-258).
findingsService.registerSource(stockAdsFindingSource);
// Hook, body, call to action, fatigue, spend concentration and winners per creative, from the platform's own checkpoints (AHM-263).
findingsService.registerSource(creativeFindingSource);
// What the hourly urgent alerts email about, so nothing lives only in an email (AHM-299).
findingsService.registerSource(urgentFindingSource);
