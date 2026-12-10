import { adsFindingRules } from './domains/ads.findings.js';
import { courierFindingRules } from './domains/courier.findings.js';
import { customerFindingRules } from './domains/customers.findings.js';
import { dataQualityFindingRules } from './domains/data-quality.findings.js';
import { deliveryHealthFindingRules } from './domains/delivery-health.findings.js';
import { moneyFindingRules } from './domains/money.findings.js';
import { productFindingRules } from './domains/products.findings.js';
import { stockAdsFindingRules } from './domains/stock-ads.findings.js';
import { creativeFindingRules } from './domains/creative.findings.js';
import { storefrontFindingRules } from './domains/storefront.findings.js';
import { FindingRegistry } from './finding-registry.js';

/** Every domain registers here. A new domain adds one line; nothing else about generation changes. */
export function buildDefaultFindingRegistry(): FindingRegistry {
  return new FindingRegistry().register([
    ...adsFindingRules,
    ...productFindingRules,
    ...moneyFindingRules,
    ...courierFindingRules,
    ...customerFindingRules,
    ...dataQualityFindingRules,
    ...deliveryHealthFindingRules,
    ...storefrontFindingRules,
    ...stockAdsFindingRules,
    ...creativeFindingRules,
  ]);
}

export const findingRegistry = buildDefaultFindingRegistry();
