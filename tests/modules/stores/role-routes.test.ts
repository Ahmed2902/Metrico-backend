import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BillingServiceModule from '../../../src/modules/billing/billing.service.js';

const mocks = vi.hoisted(() => ({ requireActive: vi.fn() }));
vi.mock('../../../src/modules/billing/billing.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof BillingServiceModule>()),
  billingService: { requireActive: mocks.requireActive, requireEntitlement: mocks.requireActive },
}));

import { app } from '../../../src/app.js';
import { issueAccessToken } from '../../../src/modules/auth/auth.utils.js';
import { CAPABILITY_NAMES, can, type Capability } from '../../../src/modules/stores/capabilities.js';
import { STORE_ROLES, type StoreRoleClaim } from '../../../src/types/auth.js';

const store = randomUUID();
const id = randomUUID();
const token = (role: StoreRoleClaim) => issueAccessToken(randomUUID(), [{ storeId: store, role }]);
beforeEach(() => mocks.requireActive.mockResolvedValue({ accessActive: true, entitlements: {} }));

/** One real route for each capability that guards routes. A role without the capability must be refused before any handler runs. */
const ROUTES: Array<[Capability, 'get' | 'post' | 'put' | 'patch' | 'delete', string]> = [
  ['viewAudit', 'get', `/v1/stores/${store}/audit`],
  ['manageFeatureFlags', 'put', `/v1/stores/${store}/feature-flags/some-flag`],
  ['manageConnections', 'post', `/v1/stores/${store}/integrations/bosta/connect`],
  ['manageConnections', 'post', `/v1/stores/${store}/integrations/shopify/sync`],
  ['manageConnections', 'post', `/v1/stores/${store}/integrations/meta/disconnect`],
  ['manageConnections', 'post', `/v1/stores/${store}/integrations/tiktok/disconnect`],
  ['manageConnections', 'post', `/v1/stores/${store}/integrations/google-ads/disconnect`],
  ['manageConnections', 'post', `/v1/stores/${store}/pixel/install`],
  ['manageConnections', 'post', `/v1/stores/${store}/shipments/${id}/link`],
  ['manageBilling', 'patch', `/v1/stores/${store}/billing/plan`],
  ['shareReports', 'post', `/v1/stores/${store}/report-links`],
  ['shareReports', 'post', `/v1/stores/${store}/report-schedules`],
  ['createReports', 'post', `/v1/stores/${store}/reports`],
  ['editCosts', 'put', `/v1/stores/${store}/costs/cogs-overrides`],
  ['viewMoney', 'get', `/v1/stores/${store}/costs/items`],
  ['viewMoney', 'get', `/v1/stores/${store}/inventory/buying-plan`],
  ['viewMoney', 'get', `/v1/stores/${store}/inventory/suppliers`],
  ['viewMoney', 'get', `/v1/stores/${store}/inventory/purchases`],
  ['viewMoney', 'get', `/v1/stores/${store}/inventory/purchases/${id}`],
  ['editCosts', 'put', `/v1/stores/${store}/inventory/suppliers/terms`],
  ['editCosts', 'post', `/v1/stores/${store}/inventory/purchases`],
  ['editCosts', 'put', `/v1/stores/${store}/inventory/purchases/${id}`],
  ['editCosts', 'put', `/v1/stores/${store}/inventory/purchases/${id}/payments`],
  ['editCosts', 'post', `/v1/stores/${store}/inventory/purchases/${id}/status`],
  ['editCosts', 'post', `/v1/stores/${store}/inventory/purchases/${id}/payments/${id}/paid`],
  ['viewMoney', 'get', `/v1/stores/${store}/business-performance/cash-forecast`],
  ['viewMoney', 'get', `/v1/stores/${store}/business-performance/cash-settings`],
  ['viewMoney', 'get', `/v1/stores/${store}/business-performance/cash-balances`],
  ['editCosts', 'put', `/v1/stores/${store}/business-performance/cash-settings`],
  ['editCosts', 'post', `/v1/stores/${store}/business-performance/cash-balances`],
  ['exportData', 'get', `/v1/stores/${store}/exports/orders`],
  ['editSettings', 'patch', `/v1/stores/${store}/intelligence/settings/inventory-planning`],
  ['manageTeam', 'get', `/v1/stores/${store}/team`],
  ['manageTeam', 'post', `/v1/stores/${store}/team/invitations`],
];

describe('routes refuse a role that lacks the capability (AHM-225)', () => {
  it('every capability that guards a route is exercised here', () => {
    const covered = new Set(ROUTES.map(([capability]) => capability));
    // shareViews and manageSharedViews are checked inside saved views; manageAiConnections by its own test; manageAdmins and
    // manageSeats inside the team service (tests/modules/team).
    for (const name of CAPABILITY_NAMES.filter((n) => !['viewStore', 'shareViews', 'manageSharedViews', 'manageAiConnections', 'manageAdmins', 'manageSeats'].includes(n))) {
      expect(covered.has(name), name).toBe(true);
    }
  });

  for (const [capability, method, path] of ROUTES) {
    for (const role of STORE_ROLES.filter((r) => !can(r, capability))) {
      it(`${role} cannot ${method.toUpperCase()} ${path.replace(store, ':storeId').replace(id, ':id')} (needs ${capability})`, async () => {
        const response = await request(app)[method](path).set('authorization', `Bearer ${await token(role)}`).send({});
        expect(response.status).toBe(403);
      });
    }
  }
});

describe('a Viewer can read but not write', () => {
  const finding = `/v1/stores/${store}/commerce/findings`;

  it('is refused on a write route that never asked for a capability', async () => {
    const response = await request(app).patch(finding).set('authorization', `Bearer ${await token('VIEWER')}`).send({});
    expect(response.status).toBe(403);
    expect(response.body.error?.code ?? response.body.code).toBe('FORBIDDEN');
  });

  it('an Analyst gets past the same route (the request fails later on its own body, not on the role)', async () => {
    const response = await request(app).patch(finding).set('authorization', `Bearer ${await token('ANALYST')}`).send({});
    expect(response.status).not.toBe(403);
  });

  it('may still keep a personal saved view', async () => {
    const response = await request(app).post(`/v1/stores/${store}/saved-views`).set('authorization', `Bearer ${await token('VIEWER')}`).send({});
    expect(response.status).not.toBe(403);
  });

  it('may not share a saved view with the team', async () => {
    const response = await request(app)
      .post(`/v1/stores/${store}/saved-views`)
      .set('authorization', `Bearer ${await token('VIEWER')}`)
      .send({ name: 'Mine', area: 'ORDERS', visibility: 'TEAM', params: {} });
    expect(response.status).toBe(403);
  });
});
