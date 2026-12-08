import { STORE_ROLES, type StoreRoleClaim } from '../../types/auth.js';

/**
 * The one table of who may do what on a store (AHM-225, 11.1). Every protected route asks for a capability through
 * `requireCapability`; no route names a role. To change who may do something, change one line here.
 *
 *   OWNER    everything, including the team and billing.
 *   ADMIN    runs the store day to day: connections, costs, settings, sharing, the team.
 *   ANALYST  works with the numbers: sees money, builds and exports reports, saves views. Changes nothing about connections,
 *            costs or settings.
 *   VIEWER   reads. Cannot see money (costs, profit, fees), export, or change anything. May keep personal saved views and
 *            disconnect their own AI client.
 *
 * Roles are per store, never per user: one person can be an Owner on one store and a Viewer on another.
 */
export const CAPABILITIES = {
  /** Read dashboards, ads, products, customers, delivery, the Advisor and data quality. */
  viewStore: { roles: ['OWNER', 'ADMIN', 'ANALYST', 'VIEWER'], description: 'Read dashboards, ads, products, customers, delivery and data quality' },
  /** Read costs, margins, fees and profit. */
  viewMoney: { roles: ['OWNER', 'ADMIN', 'ANALYST'], description: 'Read costs, fees, margins and profit' },
  /** Download CSV, Excel or PDF files. */
  exportData: { roles: ['OWNER', 'ADMIN', 'ANALYST'], description: 'Download CSV, Excel and PDF exports' },
  /** Build report snapshots and correct them. */
  createReports: { roles: ['OWNER', 'ADMIN', 'ANALYST'], description: 'Create and correct reports' },
  /** Send a report outside the app: public links and scheduled emails. */
  shareReports: { roles: ['OWNER', 'ADMIN'], description: 'Create public report links and scheduled report emails' },
  /** Make a saved view visible to the whole team. */
  shareViews: { roles: ['OWNER', 'ADMIN', 'ANALYST'], description: 'Share a saved view with the team' },
  /** Edit or delete a saved view that someone else shared with the team. */
  manageSharedViews: { roles: ['OWNER', 'ADMIN'], description: 'Edit and delete team views created by others' },
  /** Product costs, shipping rules, payment-fee rules. */
  editCosts: { roles: ['OWNER', 'ADMIN'], description: 'Change product costs, shipping rules and payment-fee rules' },
  /** Brain and decision settings (thresholds, inventory planning). */
  editSettings: { roles: ['OWNER', 'ADMIN'], description: 'Change Brain and decision settings' },
  /** Connect, disconnect and sync Shopify, ad platforms, the courier and the pixel; map ads; link shipments. */
  manageConnections: { roles: ['OWNER', 'ADMIN'], description: 'Connect, disconnect and sync data sources; map ads; link shipments' },
  /** Plan, billing portal, ad channel choice. */
  manageBilling: { roles: ['OWNER', 'ADMIN'], description: 'Choose the plan and the ad channel' },
  /** Invite, remove and change the role of team members. */
  manageTeam: { roles: ['OWNER', 'ADMIN'], description: 'Invite and remove team members and change their roles' },
  /** Give or take away the Admin role, and remove an Admin. Admins look after Analysts and Viewers only. */
  manageAdmins: { roles: ['OWNER'], description: 'Make someone an Admin, change an Admin’s role or remove an Admin' },
  /** After a plan downgrade, choose who keeps a seat. */
  manageSeats: { roles: ['OWNER'], description: 'Choose who keeps a seat after a plan downgrade' },
  /** Revoke any person's AI connection (everyone may revoke their own). */
  manageAiConnections: { roles: ['OWNER', 'ADMIN'], description: 'Revoke anyone’s AI connection' },
  /** Read the audit history: who changed what and when. */
  viewAudit: { roles: ['OWNER', 'ADMIN'], description: 'Read the audit history of changes' },
  /** Feature flags for the store. */
  manageFeatureFlags: { roles: ['OWNER', 'ADMIN'], description: 'Turn store feature flags on and off' },
} as const satisfies Record<string, { roles: readonly StoreRoleClaim[]; description: string }>;

export type Capability = keyof typeof CAPABILITIES;
export const CAPABILITY_NAMES = Object.keys(CAPABILITIES) as Capability[];

export function can(role: StoreRoleClaim | null | undefined, capability: Capability): boolean {
  if (!role) return false;
  return (CAPABILITIES[capability].roles as readonly StoreRoleClaim[]).includes(role);
}

export function capabilitiesOf(role: StoreRoleClaim): Capability[] {
  return CAPABILITY_NAMES.filter((name) => can(role, name));
}

export function isStoreRole(value: unknown): value is StoreRoleClaim {
  return typeof value === 'string' && (STORE_ROLES as readonly string[]).includes(value);
}

/**
 * Accepts a role from an older sign-in token. MEMBER was renamed ANALYST when the roles were extended; an access token issued
 * before that (valid for at most a few minutes) still carries MEMBER.
 */
export function roleFromClaim(value: unknown): StoreRoleClaim | null {
  if (value === 'MEMBER') return 'ANALYST';
  return isStoreRole(value) ? value : null;
}
