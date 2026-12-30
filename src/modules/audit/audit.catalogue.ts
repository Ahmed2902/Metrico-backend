/**
 * The audit catalogue (AHM-228): every action that writes an audit entry, who owns it, and how a request is recognised.
 *
 * Two ways in:
 *  - ROUTE_RULES turn a successful store-scoped write (POST, PUT, PATCH, DELETE) into an entry, so the action list lives in one
 *    table instead of being scattered over every service. A route with no rule here writes no entry.
 *  - `auditService.record` is called directly for what is not a request from a person: a Shopify uninstall, a plan change that
 *    Shopify reports, an OAuth connection finishing.
 */
export const AUDIT_CATEGORIES = ['CONNECTIONS', 'COSTS', 'BRAIN', 'TEAM', 'SHIPMENTS', 'SHARING', 'AI', 'BILLING', 'SETTINGS'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_ACTIONS = {
  'connection.connected': { category: 'CONNECTIONS', label: 'Connected a data source', owner: 'bosta-connection, pixel, ad-connections' },
  'connection.reconfigured': { category: 'CONNECTIONS', label: 'Chose which accounts to use', owner: 'meta, tiktok, google-ads' },
  'connection.disconnected': { category: 'CONNECTIONS', label: 'Disconnected a data source', owner: 'integrations, shopify, bosta, pixel' },
  'connection.uninstalled': { category: 'CONNECTIONS', label: 'Shopify app uninstalled', owner: 'shopify-webhook' },
  'connection.webhook_rotated': { category: 'CONNECTIONS', label: 'Replaced a courier webhook address', owner: 'bosta-connection' },
  'cost.product_cost_changed': { category: 'COSTS', label: 'Changed a product cost', owner: 'cost.service' },
  'cost.shipping_source_changed': { category: 'COSTS', label: 'Changed where shipping cost comes from', owner: 'shipping.service' },
  'cost.payment_fee_rule_changed': { category: 'COSTS', label: 'Changed a payment fee rule', owner: 'payment-fee.service' },
  'cost.operating_cost_changed': { category: 'COSTS', label: 'Changed a fixed or one-off cost', owner: 'operating-cost.service' },
  'cost.expense_changed': { category: 'COSTS', label: 'Changed an expense', owner: 'expense.service' },
  'cost.return_changed': { category: 'COSTS', label: 'Changed a return inspection or return cost', owner: 'returns.service' },
  'cost.supplier_terms_changed': { category: 'COSTS', label: 'Changed a supplier’s payment terms', owner: 'inventory purchase.service' },
  'cost.stock_loss_changed': { category: 'COSTS', label: 'Changed lost or damaged stock', owner: 'costs stock-loss.service' },
  'cost.stock_purchase_changed': { category: 'COSTS', label: 'Changed a stock purchase', owner: 'inventory purchase.service' },
  'cost.cash_changed': { category: 'COSTS', label: 'Changed the cash forecast settings or balance', owner: 'business-performance cash-settings.service' },
  'cost.month_closing_changed': { category: 'COSTS', label: 'Closed a month or opened it again', owner: 'business-performance month-closing.service' },
  'cost.payout_mark_changed': { category: 'COSTS', label: 'Changed up to which day a courier or payment company has paid', owner: 'business-performance who-owes-what.service' },
  'cost.fee_vat_changed': { category: 'COSTS', label: 'Changed the VAT on fees', owner: 'bosta-connection, business-performance' },
  'cost.vat_invoice_changed': { category: 'COSTS', label: 'Added or removed a VAT invoice', owner: 'business-performance vat.service' },
  'brain.edited': { category: 'BRAIN', label: 'Edited the Business Brain', owner: 'brain.service' },
  'team.member_invited': { category: 'TEAM', label: 'Invited someone', owner: 'team.service' },
  'team.invitation_cancelled': { category: 'TEAM', label: 'Cancelled an invitation', owner: 'team.service' },
  'team.role_changed': { category: 'TEAM', label: 'Changed someone’s role', owner: 'team.service' },
  'team.member_removed': { category: 'TEAM', label: 'Removed someone', owner: 'team.service' },
  'team.member_restored': { category: 'TEAM', label: 'Restored someone', owner: 'team.service' },
  'team.seats_chosen': { category: 'TEAM', label: 'Chose who keeps a seat', owner: 'team.service' },
  'shipment.linked': { category: 'SHIPMENTS', label: 'Linked a shipment to an order by hand', owner: 'shipment-link.service' },
  'shipment.unlinked': { category: 'SHIPMENTS', label: 'Unlinked a shipment from an order', owner: 'shipment-link.service' },
  'report.link_created': { category: 'SHARING', label: 'Created a public report link', owner: 'report-link.service' },
  'report.link_revoked': { category: 'SHARING', label: 'Revoked a public report link', owner: 'report-link.service' },
  'report.schedule_created': { category: 'SHARING', label: 'Scheduled a report email', owner: 'report-schedule.service' },
  'report.schedule_changed': { category: 'SHARING', label: 'Changed a scheduled report email', owner: 'report-schedule.service' },
  'report.schedule_deleted': { category: 'SHARING', label: 'Deleted a scheduled report email', owner: 'report-schedule.service' },
  'ai.connection_revoked': { category: 'AI', label: 'Revoked an AI connection', owner: 'mcp connection.service' },
  'billing.plan_changed': { category: 'BILLING', label: 'Chose a plan', owner: 'billing.service' },
  'billing.ad_provider_changed': { category: 'BILLING', label: 'Chose the ad channel', owner: 'billing.service' },
  'billing.subscription_updated': { category: 'BILLING', label: 'Shopify reported a subscription change', owner: 'billing.service' },
  'settings.urgent_alerts_changed': { category: 'SETTINGS', label: 'Changed the urgent alerts', owner: 'business-alerts' },
  'settings.inventory_changed': { category: 'SETTINGS', label: 'Changed an inventory setting', owner: 'inventory' },
} as const satisfies Record<string, { category: AuditCategory; label: string; owner: string }>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
export const AUDIT_ACTION_KEYS = Object.keys(AUDIT_ACTIONS) as AuditAction[];

export type RuleContext = { groups: Record<string, string>; body: Record<string, unknown> };
export type RouteRule = {
  action: AuditAction;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Matched against the path after `/v1/stores/:storeId`. */
  pattern: RegExp;
  summary: (context: RuleContext) => string;
  /** The named group that identifies what changed. */
  target?: { type: string; group: string };
  /** Request body fields that may be copied into the entry. Nothing else from a body is ever stored. */
  pick?: readonly string[];
};

const PROVIDERS = 'meta|tiktok|google-ads|bosta|shopify';
const PROVIDER_NAMES: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok', 'google-ads': 'Google Ads', bosta: 'Bosta', shopify: 'Shopify', pixel: 'the Shopify pixel' };
const providerName = (group: string | undefined) => PROVIDER_NAMES[group ?? ''] ?? 'a data source';
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const SHIPPING_SOURCES: Record<string, string> = {
  COURIER: 'Set shipping cost to come from the courier’s fees',
  SHOPIFY_SHIPPING_CHARGE: 'Set shipping cost to what the customer paid for shipping',
  MERCHANT_RULE: 'Set shipping cost to your own shipping rates',
};
/** "2026-11" as "November 2026". */
const monthName = (value: unknown) => {
  const month = text(value);
  return month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'a month';
};
const role = (value: unknown) => (text(value) ?? 'a new role').toLowerCase();

export const ROUTE_RULES: readonly RouteRule[] = [
  // Connections
  { action: 'connection.connected', method: 'POST', pattern: /^\/integrations\/(?<provider>bosta)\/connect$/, target: { type: 'provider', group: 'provider' }, summary: (c) => `Connected ${providerName(c.groups.provider)}` },
  { action: 'connection.connected', method: 'POST', pattern: /^\/(?<provider>pixel)\/install$/, target: { type: 'provider', group: 'provider' }, summary: () => 'Installed the Shopify pixel' },
  { action: 'connection.reconfigured', method: 'POST', pattern: /^\/integrations\/(?<provider>meta|tiktok|google-ads)\/configure$/, target: { type: 'provider', group: 'provider' }, summary: (c) => `Chose the ${providerName(c.groups.provider)} accounts to use` },
  { action: 'connection.disconnected', method: 'POST', pattern: new RegExp(`^/integrations/(?<provider>${PROVIDERS})/disconnect$`), target: { type: 'provider', group: 'provider' }, summary: (c) => `Disconnected ${providerName(c.groups.provider)}` },
  { action: 'connection.disconnected', method: 'POST', pattern: /^\/(?<provider>pixel)\/disconnect$/, target: { type: 'provider', group: 'provider' }, summary: () => 'Disconnected the Shopify pixel' },
  { action: 'connection.webhook_rotated', method: 'POST', pattern: /^\/integrations\/(?<provider>bosta)\/webhook\/rotate$/, target: { type: 'provider', group: 'provider' }, summary: () => 'Replaced the Bosta webhook address' },

  { action: 'connection.reconfigured', method: 'PUT', pattern: /^\/integrations\/payment-gateways\/(?<provider>paymob)\/api-key$/, target: { type: 'provider', group: 'provider' }, summary: (c) => (c.body.apiKey === null ? 'Removed the Paymob API key' : 'Saved a Paymob API key') },

  // Costs and shipping
  { action: 'cost.fee_vat_changed', method: 'PUT', pattern: /^\/integrations\/(?<provider>bosta)\/fees$/, target: { type: 'provider', group: 'provider' }, pick: ['vat'], summary: () => 'Changed what Bosta’s fees include' },
  { action: 'cost.fee_vat_changed', method: 'PUT', pattern: /^\/business-performance\/vat\/product-costs$/, pick: ['vatPercent', 'vatOnTop'], summary: () => 'Changed the VAT in product costs' },
  { action: 'cost.fee_vat_changed', method: 'PUT', pattern: /^\/business-performance\/vat\/ad-bills$/, pick: ['provider', 'vatPercent'], summary: () => 'Changed the VAT on ad bills' },
  { action: 'cost.fee_vat_changed', method: 'PUT', pattern: /^\/business-performance\/vat\/gets-vat-back$/, pick: ['getsVatBack'], summary: () => 'Changed whether the business gets VAT back' },
  { action: 'cost.shipping_source_changed', method: 'PUT', pattern: /^\/costs\/shipping\/setting$/, pick: ['source'], summary: (c) => SHIPPING_SOURCES[text(c.body.source) ?? ''] ?? 'Changed where the shipping cost comes from' },
  { action: 'cost.payment_fee_rule_changed', method: 'PUT', pattern: /^\/costs\/payment-fees\/rules$/, pick: ['gatewayKey'], summary: () => 'Changed a payment fee rule' },
  { action: 'cost.payment_fee_rule_changed', method: 'POST', pattern: /^\/costs\/payment-fees\/rules\/(?<gatewayKey>[^/]+)\/end$/, target: { type: 'gateway', group: 'gatewayKey' }, summary: () => 'Ended a payment fee rule' },
  { action: 'cost.product_cost_changed', method: 'PUT', pattern: /^\/costs\/cogs-overrides$/, summary: () => 'Changed a product cost' },
  { action: 'cost.product_cost_changed', method: 'POST', pattern: /^\/costs\/cogs-overrides\/(?<id>[^/]+)\/end$/, target: { type: 'cost_override', group: 'id' }, summary: () => 'Ended a product cost override' },
  { action: 'cost.product_cost_changed', method: 'POST', pattern: /^\/costs\/items$/, summary: () => 'Added a cost item' },
  { action: 'cost.product_cost_changed', method: 'PUT', pattern: /^\/costs\/items\/(?<itemKey>[^/]+)$/, target: { type: 'cost_item', group: 'itemKey' }, summary: () => 'Changed a cost item' },
  { action: 'cost.product_cost_changed', method: 'POST', pattern: /^\/costs\/items\/(?<itemKey>[^/]+)\/end$/, target: { type: 'cost_item', group: 'itemKey' }, summary: () => 'Ended a cost item' },
  { action: 'cost.operating_cost_changed', method: 'POST', pattern: /^\/costs\/fixed$/, summary: () => 'Added a fixed cost' },
  { action: 'cost.operating_cost_changed', method: 'PUT', pattern: /^\/costs\/fixed\/(?<costKey>[^/]+)$/, target: { type: 'fixed_cost', group: 'costKey' }, summary: () => 'Changed a fixed cost' },
  { action: 'cost.operating_cost_changed', method: 'POST', pattern: /^\/costs\/fixed\/(?<costKey>[^/]+)\/end$/, target: { type: 'fixed_cost', group: 'costKey' }, summary: () => 'Ended a fixed cost' },
  { action: 'cost.operating_cost_changed', method: 'POST', pattern: /^\/costs\/one-offs$/, summary: () => 'Added a one-off cost' },
  { action: 'cost.operating_cost_changed', method: 'DELETE', pattern: /^\/costs\/one-offs\/(?<id>[^/]+)$/, target: { type: 'one_off_cost', group: 'id' }, summary: () => 'Deleted a one-off cost' },
  { action: 'cost.stock_loss_changed', method: 'POST', pattern: /^\/costs\/stock-losses$/, summary: () => 'Recorded lost or damaged stock' },
  { action: 'cost.stock_loss_changed', method: 'DELETE', pattern: /^\/costs\/stock-losses\/(?<id>[^/]+)$/, target: { type: 'stock_loss', group: 'id' }, summary: () => 'Removed a record of lost or damaged stock' },
  // Expenses. No name, amount, date or note is copied. The preview saves nothing and has no rule.
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/salaries$/, summary: () => 'Added a salary' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/salaries\/(?<id>[^/]+)\/changes$/, target: { type: 'salary', group: 'id' }, summary: () => 'Changed a salary' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/salaries\/(?<id>[^/]+)\/end$/, target: { type: 'salary', group: 'id' }, summary: () => 'Ended a salary' },
  { action: 'cost.expense_changed', method: 'DELETE', pattern: /^\/costs\/salaries\/(?<id>[^/]+)$/, target: { type: 'salary', group: 'id' }, summary: () => 'Removed a salary' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expenses$/, summary: () => 'Added an expense' },
  { action: 'cost.expense_changed', method: 'PATCH', pattern: /^\/costs\/expenses\/(?<id>[^/]+)$/, target: { type: 'expense', group: 'id' }, summary: () => 'Edited an expense' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expenses\/(?<id>[^/]+)\/changes$/, target: { type: 'expense', group: 'id' }, summary: () => 'Changed the plan of an expense' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expenses\/(?<id>[^/]+)\/end$/, target: { type: 'expense', group: 'id' }, summary: () => 'Ended an expense' },
  { action: 'cost.expense_changed', method: 'DELETE', pattern: /^\/costs\/expenses\/(?<id>[^/]+)$/, target: { type: 'expense', group: 'id' }, summary: () => 'Removed an expense' },
  { action: 'cost.expense_changed', method: 'PUT', pattern: /^\/costs\/expenses\/(?<id>[^/]+)\/payments\/(?<periodStart>[^/]+)$/, target: { type: 'expense', group: 'id' }, summary: () => 'Changed one payment of an expense' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expenses\/(?<id>[^/]+)\/payments\/(?<periodStart>[^/]+)\/paid$/, target: { type: 'expense', group: 'id' }, summary: (c) => (c.body.paidDate === null ? 'Marked a payment of an expense unpaid' : 'Marked a payment of an expense paid') },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expense-groups$/, summary: () => 'Added an expense group' },
  { action: 'cost.expense_changed', method: 'PATCH', pattern: /^\/costs\/expense-groups\/(?<id>[^/]+)$/, target: { type: 'expense_group', group: 'id' }, summary: () => 'Changed an expense group' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/expense-departments$/, summary: () => 'Added a department' },
  { action: 'cost.expense_changed', method: 'PATCH', pattern: /^\/costs\/expense-departments\/(?<id>[^/]+)$/, target: { type: 'expense_department', group: 'id' }, summary: () => 'Changed a department' },
  { action: 'cost.expense_changed', method: 'POST', pattern: /^\/costs\/fixed\/(?<costKey>[^/]+)\/payment-day$/, target: { type: 'fixed_cost', group: 'costKey' }, summary: () => 'Gave a fixed cost a payment day' },
  { action: 'cost.return_changed', method: 'PUT', pattern: /^\/costs\/returns\/setting$/, pick: ['backInStockUnlessLost'], summary: (c) => (String(c.body.backInStockUnlessLost) === 'true' ? 'Set returned items to count as back in stock unless marked as lost' : 'Stopped counting unchecked returned items as back in stock') },
  { action: 'cost.return_changed', method: 'PUT', pattern: /^\/costs\/returns\/orders\/(?<orderId>[^/]+)\/inspection$/, target: { type: 'order', group: 'orderId' }, summary: () => 'Recorded a return inspection' },
  { action: 'cost.return_changed', method: 'POST', pattern: /^\/costs\/returns\/orders\/(?<orderId>[^/]+)\/costs$/, target: { type: 'order', group: 'orderId' }, summary: () => 'Recorded a return cost' },

  // Stock purchases. Only a status is copied: supplier names, prices and notes stay out of the audit history.
  { action: 'cost.supplier_terms_changed', method: 'PUT', pattern: /^\/inventory\/suppliers\/terms$/, summary: () => 'Changed a supplier’s payment terms' },
  { action: 'cost.stock_purchase_changed', method: 'POST', pattern: /^\/inventory\/purchases$/, pick: ['status'], summary: () => 'Added a stock purchase' },
  { action: 'cost.stock_purchase_changed', method: 'PUT', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)$/, target: { type: 'stock_purchase', group: 'id' }, summary: () => 'Edited a stock purchase' },
  { action: 'cost.stock_purchase_changed', method: 'PUT', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)\/payments$/, target: { type: 'stock_purchase', group: 'id' }, summary: () => 'Edited the payments of a stock purchase' },
  { action: 'cost.stock_purchase_changed', method: 'PUT', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)\/vat$/, target: { type: 'stock_purchase', group: 'id' }, summary: () => 'Changed the VAT of a stock purchase' },
  { action: 'cost.stock_purchase_changed', method: 'PUT', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)\/costs$/, target: { type: 'stock_purchase', group: 'id' }, summary: () => 'Changed the prices, freight or customs of a stock purchase' },
  { action: 'cost.stock_purchase_changed', method: 'POST', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)\/status$/, target: { type: 'stock_purchase', group: 'id' }, pick: ['status'], summary: (c) => `Marked a stock purchase ${(text(c.body.status) ?? 'with a new status').toLowerCase()}` },
  { action: 'cost.stock_purchase_changed', method: 'POST', pattern: /^\/inventory\/purchases\/(?<id>[^/]+)\/payments\/(?<paymentId>[^/]+)\/paid$/, target: { type: 'stock_purchase', group: 'id' }, summary: (c) => (c.body.paidDate === null ? 'Marked a supplier payment unpaid' : 'Marked a supplier payment paid') },

  // Cash forecast. No amount, date or note is copied.
  { action: 'cost.cash_changed', method: 'PUT', pattern: /^\/business-performance\/cash-settings$/, summary: () => 'Changed the cash forecast settings' },
  { action: 'cost.cash_changed', method: 'POST', pattern: /^\/business-performance\/cash-balances$/, summary: () => 'Entered a cash balance' },

  // Closing a month. The reason for opening it again stays in the closing itself.
  { action: 'cost.month_closing_changed', method: 'POST', pattern: /^\/business-performance\/profit-and-loss\/closing$/, pick: ['month'], summary: (c) => `Closed ${monthName(c.body.month)}` },
  { action: 'cost.month_closing_changed', method: 'POST', pattern: /^\/business-performance\/profit-and-loss\/closing\/reopen$/, pick: ['month'], summary: (c) => `Opened ${monthName(c.body.month)} again` },

  // Who owes what. The company and the day are the whole change.
  { action: 'cost.payout_mark_changed', method: 'PUT', pattern: /^\/business-performance\/who-owes-what\/paid-up-to$/, pick: ['party', 'paidUpTo'], summary: (c) => (c.body.paidUpTo === null ? 'Removed a “paid up to” day' : 'Said up to which day a courier or payment company has paid') },

  // VAT invoices. No name, amount or date is copied.
  { action: 'cost.vat_invoice_changed', method: 'POST', pattern: /^\/business-performance\/vat\/invoices$/, summary: () => 'Added a VAT invoice' },
  { action: 'cost.vat_invoice_changed', method: 'DELETE', pattern: /^\/business-performance\/vat\/invoices\/(?<id>[^/]+)$/, target: { type: 'vat_invoice', group: 'id' }, summary: () => 'Removed a VAT invoice' },

  // Business Brain
  { action: 'brain.edited', method: 'PUT', pattern: /^\/business-brain\/(?<section>[^/]+)$/, target: { type: 'brain_section', group: 'section' }, summary: (c) => `Changed the ${c.groups.section?.toLowerCase().replace(/[-_]/g, ' ')} in the Business Brain` },

  // Team
  { action: 'team.member_invited', method: 'POST', pattern: /^\/team\/invitations$/, pick: ['role'], summary: (c) => `Invited someone as ${role(c.body.role)}` },
  { action: 'team.invitation_cancelled', method: 'DELETE', pattern: /^\/team\/invitations\/(?<invitationId>[^/]+)$/, target: { type: 'invitation', group: 'invitationId' }, summary: () => 'Cancelled an invitation' },
  { action: 'team.role_changed', method: 'PATCH', pattern: /^\/team\/members\/(?<userId>[^/]+)$/, target: { type: 'user', group: 'userId' }, pick: ['role'], summary: (c) => `Changed a member’s role to ${role(c.body.role)}` },
  { action: 'team.member_removed', method: 'DELETE', pattern: /^\/team\/members\/(?<userId>[^/]+)$/, target: { type: 'user', group: 'userId' }, summary: () => 'Removed a member' },
  { action: 'team.member_restored', method: 'POST', pattern: /^\/team\/members\/(?<userId>[^/]+)\/restore$/, target: { type: 'user', group: 'userId' }, pick: ['role'], summary: () => 'Restored a member' },
  { action: 'team.seats_chosen', method: 'POST', pattern: /^\/team\/seats$/, summary: () => 'Chose who keeps a seat' },

  // Manual shipment links
  { action: 'shipment.linked', method: 'POST', pattern: /^\/shipments\/(?<shipmentId>[^/]+)\/link$/, target: { type: 'shipment', group: 'shipmentId' }, pick: ['orderId'], summary: () => 'Linked a shipment to an order by hand' },
  { action: 'shipment.unlinked', method: 'POST', pattern: /^\/shipments\/(?<shipmentId>[^/]+)\/unlink$/, target: { type: 'shipment', group: 'shipmentId' }, summary: () => 'Unlinked a shipment from its order' },

  // Report sharing
  { action: 'report.link_created', method: 'POST', pattern: /^\/report-links$/, pick: ['reportId', 'expiresInDays', 'neverExpires'], summary: () => 'Created a public report link' },
  { action: 'report.link_revoked', method: 'POST', pattern: /^\/report-links\/(?<linkId>[^/]+)\/revoke$/, target: { type: 'report_link', group: 'linkId' }, summary: () => 'Revoked a public report link' },
  { action: 'report.schedule_created', method: 'POST', pattern: /^\/report-schedules$/, summary: () => 'Scheduled a report email' },
  { action: 'report.schedule_changed', method: 'PATCH', pattern: /^\/report-schedules\/(?<scheduleId>[^/]+)$/, target: { type: 'report_schedule', group: 'scheduleId' }, summary: () => 'Changed a scheduled report email' },
  { action: 'report.schedule_deleted', method: 'DELETE', pattern: /^\/report-schedules\/(?<scheduleId>[^/]+)$/, target: { type: 'report_schedule', group: 'scheduleId' }, summary: () => 'Deleted a scheduled report email' },

  // AI connections
  { action: 'ai.connection_revoked', method: 'DELETE', pattern: /^\/ai-connections\/(?<connectionId>[^/]+)$/, target: { type: 'ai_connection', group: 'connectionId' }, summary: () => 'Revoked an AI connection' },

  // Billing
  { action: 'billing.plan_changed', method: 'PATCH', pattern: /^\/billing\/plan$/, pick: ['plan'], summary: (c) => `Chose the ${(text(c.body.plan) ?? 'a new').toLowerCase()} plan` },
  { action: 'billing.ad_provider_changed', method: 'PATCH', pattern: /^\/billing\/ad-provider$/, pick: ['provider'], summary: (c) => `Chose ${text(c.body.provider) ?? 'an'} ad channel` },

  // Settings
  { action: 'settings.urgent_alerts_changed', method: 'PUT', pattern: /^\/urgent-alerts\/settings$/, summary: () => 'Changed the urgent alert settings' },
  { action: 'settings.inventory_changed', method: 'PATCH', pattern: /^\/inventory\/locations\/(?<id>[^/]+)$/, target: { type: 'location', group: 'id' }, summary: () => 'Changed an inventory location setting' },
  { action: 'settings.inventory_changed', method: 'PUT', pattern: /^\/inventory\/planning\/overrides$/, summary: () => 'Changed an inventory planning override' },
  { action: 'settings.inventory_changed', method: 'DELETE', pattern: /^\/inventory\/planning\/overrides\/(?<id>[^/]+)$/, target: { type: 'planning_override', group: 'id' }, summary: () => 'Removed an inventory planning override' },
];

export function matchRule(method: string, path: string): { rule: RouteRule; groups: Record<string, string> } | null {
  for (const rule of ROUTE_RULES) {
    if (rule.method !== method) continue;
    const match = rule.pattern.exec(path);
    if (match) return { rule, groups: { ...(match.groups ?? {}) } };
  }
  return null;
}
