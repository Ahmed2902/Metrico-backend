export { customersService, CustomersService, customersQuerySchema, COHORT_MONTHS } from './customers.service.js';
export type { CustomersQuery } from './customers.service.js';
export { CustomersRepository } from './customers.repository.js';
export * from './customer-aggregates.js';
export { createCustomerFindingSource, customerFindingSource, CUSTOMER_FINDINGS_DAYS } from './customer-findings.source.js';
export { customerFindingDrafts } from './customer-findings.js';
export type { CustomerFindingInput, CustomerCourierMode } from './customer-findings.js';
export { buildRetention, ltvAdjusted, CAMPAIGN_RETENTION_CONFIG, RETENTION_HORIZONS } from './campaign-retention.js';
export type { CampaignRetention, LtvAdjusted, RetentionPoint, RetentionRead } from './campaign-retention.js';
