import { z } from 'zod';

import { customersQuerySchema, customersService, type CustomersService } from '../../customers/index.js';
import type { McpToolDefinition } from './brain-mcp-tools.js';

/**
 * Customers, read-only (AHM-188). The numbers are the Customers screen's own read, so a connected AI can never quote a
 * repeat rate or lifetime value that differs from the app. No customer key, name, email or phone is ever returned. An
 * unknown amount is `null` with a state; it is never 0.
 */
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const outputSchema = { type: 'object', properties: { data: {} }, required: ['data'], additionalProperties: false };
const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

export const CUSTOMERS_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'metrico_get_customers',
    title: 'Customers: new vs returning, cohorts and lifetime value',
    description:
      'Customer numbers from the same read as the Customers screen. `overview` (default): new vs returning orders and customers, repeat rate, orders per customer, average order value for new and returning customers, days to a second order, and the previous period. `cohorts`: customers grouped by first-order month with retention and cumulative net revenue and contribution per customer for months 0 to 12. `breakdown`: customers by first-order channel (`channel`) or first product (`firstProduct`) with repeat rate and lifetime value. New vs returning comes from Shopify’s own order count; a cohort needs a verified first order. Lifetime value is what customers have spent so far, not a prediction. An unknown amount is null with a state (never 0). By first product, customers whose first product cannot be decided are one group with key null and a reason: never recommend it. No customer is ever identified. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        view: { enum: ['overview', 'cohorts', 'breakdown'], description: 'Which part to return. Defaults to overview.' },
        breakdown: { enum: ['channel', 'firstProduct'], description: 'Required for view=breakdown.' },
        days: { type: 'integer', minimum: 1, maximum: 365, description: 'Completed store-local days ending today. Defaults to 30. Ignored when from and to are given.' },
        from: { ...DATE, description: 'Start date (YYYY-MM-DD, store timezone). Give together with to.' },
        to: { ...DATE, description: 'End date (YYYY-MM-DD, store timezone). Give together with from.' },
        compare: { type: 'boolean', description: 'Include the previous period of the same length. Defaults to true.' },
      },
      additionalProperties: false,
    },
    outputSchema,
    annotations,
  },
] as const;

const input = z
  .object({
    view: z.enum(['overview', 'cohorts', 'breakdown']).default('overview'),
    breakdown: z.enum(['channel', 'firstProduct']).optional(),
    days: z.number().int().min(1).max(365).optional(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    compare: z.boolean().default(true),
  })
  .strict()
  .refine((v) => Boolean(v.from) === Boolean(v.to), { message: 'from and to must be given together' })
  .refine((v) => v.view !== 'breakdown' || Boolean(v.breakdown), { message: 'breakdown is required for view=breakdown' });

const names = new Set(CUSTOMERS_MCP_TOOLS.map((t) => t.name));

export class CustomersMcpToolExecutor {
  constructor(private readonly customers: Pick<CustomersService, 'read'> = customersService) {}

  has(name: string) {
    return names.has(name);
  }

  async call(storeId: string, name: string, raw: unknown) {
    if (name !== 'metrico_get_customers') throw new Error(`Unknown Metrico MCP tool: ${name}`);
    const args = input.parse(raw ?? {});
    // The same query the REST route parses, so both return the same numbers.
    const read = await this.customers.read(
      storeId,
      customersQuerySchema.parse({ ...(args.from ? { from: args.from, to: args.to } : {}), days: args.days ?? 30, compare: String(args.compare) }),
    );
    const shared = { contractVersion: read.contractVersion, range: read.range, currency: read.currency, identity: read.identity, basis: read.basis, courier: read.courier, dataQuality: read.dataQuality };
    if (args.view === 'cohorts') return { ...shared, cohorts: read.cohorts };
    if (args.view === 'breakdown') return { ...shared, breakdown: args.breakdown, groups: read.breakdowns[args.breakdown!] };
    return { ...shared, period: read.period, previous: read.previous };
  }
}
export const customersMcpToolExecutor = new CustomersMcpToolExecutor();
