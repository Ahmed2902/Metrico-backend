import { afterEach, describe, expect, it, vi } from 'vitest';

import { ForecastService, forecastListQuerySchema, forecastService, inventoryForecastCaptureSource } from '../../../src/modules/inventory/forecast.service.js';

afterEach(() => vi.restoreAllMocks());

describe('Forecast service (AHM-199)', () => {
  it('validates the list query like the REST route does', () => {
    expect(forecastListQuerySchema.parse({})).toEqual({ page: 1, limit: 25, status: 'ALL', sort: 'urgency', includeNoDemand: false });
    expect(forecastListQuerySchema.parse({ status: 'REORDER_NOW', includeNoDemand: 'true', limit: '100' })).toMatchObject({ status: 'REORDER_NOW', includeNoDemand: true, limit: 100 });
    for (const bad of [{ status: 'SOON' }, { sort: 'available_asc' }, { limit: 101 }, { page: 0 }, { includeNoDemand: 'yes' }]) expect(() => forecastListQuerySchema.parse(bad)).toThrow();
  });

  it('refuses a variant the facts do not contain', async () => {
    const facts = { facts: vi.fn().mockResolvedValue({ context: { today: '2026-03-10', to: '2026-03-09', dates28: [], store: { ianaTimezone: 'UTC' } }, courierConnected: false, entries: [], rows: [], total: 0 }) };
    const planning = { resolveMany: vi.fn().mockResolvedValue(new Map()) };
    const service = new ForecastService(facts as never, planning as never, { replaceDay: vi.fn(), history: vi.fn(), latest: vi.fn() } as never);
    await expect(service.detail('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('the daily capture hook raises no findings, and a failed capture never fails the findings run', async () => {
    const capture = vi.spyOn(forecastService, 'capture').mockResolvedValue({ date: '2026-03-10', stored: 2 });
    expect(await inventoryForecastCaptureSource('11111111-1111-4111-8111-111111111111')).toEqual([]);
    expect(capture).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111');
    capture.mockRejectedValue(new Error('database down'));
    expect(await inventoryForecastCaptureSource('11111111-1111-4111-8111-111111111111')).toEqual([]);
  });
});
