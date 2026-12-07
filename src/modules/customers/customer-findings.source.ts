import type { FindingDraftSource } from '../intelligence/index.js';
import { customerFindingDrafts } from './customer-findings.js';
import { customersQuerySchema, customersService, type CustomersService } from './customers.service.js';

/** Window the daily customer findings read: the last 90 days against the 90 before, so a rate has enough customers. */
export const CUSTOMER_FINDINGS_DAYS = 90;

/**
 * Raises customer findings from the same read the Customers screen uses (AHM-188). Registered with the findings
 * generator at worker start-up. A failed read throws, so the last good findings stay in place. A store that has not
 * switched customer identity on has no customers to measure, so nothing is raised for it.
 */
export function createCustomerFindingSource(deps: { customers?: Pick<CustomersService, 'read'> } = {}): FindingDraftSource {
  const customers = deps.customers ?? customersService;
  return async (storeId) => {
    const read = await customers.read(storeId, customersQuerySchema.parse({ days: CUSTOMER_FINDINGS_DAYS, compare: 'true' }));
    if (read.identity.state === 'NOT_CAPTURED') return [];
    return customerFindingDrafts({
      currency: read.currency,
      period: read.period,
      previous: read.previous,
      cohorts: read.cohorts.items,
      breakdowns: { channel: read.breakdowns.channel.groups, firstProduct: read.breakdowns.firstProduct.groups },
      courierMode: read.courier.mode,
    });
  };
}
export const customerFindingSource = createCustomerFindingSource();
