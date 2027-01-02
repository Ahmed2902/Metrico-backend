import { describe, expect, it, vi } from 'vitest';

import { apiKeyAuth } from '../../../src/modules/bosta/bosta.auth.js';
import { BostaApiError, BostaClient, orderMentionsIn } from '../../../src/modules/bosta/bosta.client.js';

// Mocked responses only. No real Bosta account has been used (AHM-204); response bodies are guesses of the
// shape the official SDKs show, not Bosta's published schema.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const make = (fetchImpl: ReturnType<typeof vi.fn>) => new BostaClient('https://app.bosta.test/api/v2', fetchImpl as never);
const auth = apiKeyAuth('KEY-12345678');

describe('BostaClient', () => {
  it('refuses a plain-http base URL, because the key travels in a header', () => {
    expect(() => new BostaClient('http://app.bosta.co/api/v2')).toThrow(/https/);
  });

  it('validates a key with one GET and the Authorization header exactly as documented (no Bearer)', async () => {
    const fetchMock = vi.fn(async () => json(200, { data: [] }));
    await make(fetchMock).validateKey(auth);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://app.bosta.test/api/v2/pickup-locations');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>).Authorization).toBe('KEY-12345678');
    expect(init.redirect).toBe('error');
  });

  it.each([
    [401, 'INVALID_KEY'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
    [400, 'UNEXPECTED'],
  ])('maps HTTP %i to %s without leaking the key or the body', async (status, kind) => {
    const client = make(vi.fn(async () => json(status, { message: 'secret detail KEY-12345678' })));
    const error = await client.validateKey(auth).catch((e: unknown) => e as BostaApiError);
    expect(error).toBeInstanceOf(BostaApiError);
    expect((error as BostaApiError).kind).toBe(kind);
    expect((error as BostaApiError).message).not.toContain('KEY-12345678');
    expect((error as BostaApiError).message).not.toContain('secret detail');
  });

  it('asks a second documented read, with its required page, when the first answer says nothing about the key', async () => {
    for (const first of [400, 403, 404]) {
      const fetchMock = vi.fn().mockResolvedValueOnce(json(first, {})).mockResolvedValueOnce(json(200, { data: { list: [] } }));
      await make(fetchMock).validateKey(auth);
      expect(fetchMock.mock.calls[1]![0]).toBe('https://app.bosta.test/api/v2/pickups?page=1&limit=1');
    }
  });

  it('does not ask twice about a wrong key, and tells a wrong key from a key without the right', async () => {
    const wrong = vi.fn(async () => json(401, { success: false, errorCode: 1028 }));
    await expect(make(wrong).validateKey(auth)).rejects.toMatchObject({ kind: 'INVALID_KEY' });
    expect(wrong).toHaveBeenCalledTimes(1);
    await expect(make(vi.fn(async () => json(401, { success: false, errorCode: 1007 }))).validateKey(auth)).rejects.toMatchObject({ kind: 'FORBIDDEN' });
  });

  it('treats a network failure as unavailable', async () => {
    const client = make(vi.fn(async () => { throw new Error('connect ECONNREFUSED with KEY-12345678'); }));
    const error = await client.validateKey(auth).catch((e: unknown) => e as BostaApiError);
    expect(error).toMatchObject({ kind: 'UNAVAILABLE' });
    expect((error as Error).message).not.toContain('KEY-12345678');
  });

  it('reads a delivery tolerantly: wrapped or bare, numeric or object state and type', async () => {
    const wrapped = make(vi.fn(async () => json(200, { success: true, data: { _id: 'abc', trackingNumber: 123, state: { code: 45, value: 'Delivered' }, type: 'SEND', cod: '450', businessReference: ' #1001 ', updatedAt: '2026-12-01T10:00:00Z' } })));
    expect(await wrapped.getDelivery(auth, 'abc')).toEqual({
      id: 'abc', trackingNumber: '123', state: 45, type: 'SEND', cod: 450, businessReference: '#1001', updatedAt: new Date('2026-12-01T10:00:00Z'),
    });
    const bare = make(vi.fn(async () => json(200, { _id: 'x', state: '24', type: { code: 30 } })));
    expect(await bare.getDelivery(auth, 'x')).toMatchObject({ state: 24, type: 'EXCHANGE' });
    const other = make(vi.fn(async () => json(200, { _id: 'y', businessReference: ' ', uniqueBusinessReference: '#1002' })));
    expect((await other.getDelivery(auth, 'y')).businessReference).toBe('#1002');
  });

  it('reads the fee and the attempts of the documented answer, and never a price it cannot read', async () => {
    const get = (extra: object) => make(vi.fn(async () => json(200, { data: { _id: 'NGnhfEz_cb', state: { code: 10, value: 'Pickup requested' }, type: { code: 10, value: 'Send' }, cod: 50, ...extra } }))).getDelivery(auth, '5108002');
    expect(await get({ shipmentFees: 63.949, deliveryAttemptsLength: 2, updatedAt: 'Mon Feb 08 2021 14:38:07 GMT+0200 (Eastern European Standard Time)' })).toMatchObject({ fee: 63.949, attempts: 2, type: 'SEND', updatedAt: new Date('2021-02-08T12:38:07Z') });
    expect(await get({ shipmentFees: '63.5' })).toMatchObject({ fee: 63.5 });
    for (const shipmentFees of [undefined, null, '', 'free', -5, {}, true]) expect((await get({ shipmentFees })).fee).toBeUndefined();
  });

  it('reads the city and district names of the address, and nothing else from it', async () => {
    const get = (dropOffAddress: unknown) => make(vi.fn(async () => json(200, { _id: 'x', state: 24, dropOffAddress }))).getDelivery(auth, 'x');
    const documented = await get({ city: 'Cairo', zoneName: 'Nasr City', districtName: 'First District', firstLine: '12 Secret St', buildingNumber: '4' });
    expect(documented).toMatchObject({ city: 'Cairo', district: 'First District' });
    expect(JSON.stringify(documented)).not.toMatch(/Secret|"4"/);
    expect(await get({ city: { name: 'Giza' }, zone: { name: 'Dokki' } })).toMatchObject({ city: 'Giza', district: 'Dokki' });
    // An address in a shape we do not know never costs the shipment its status.
    expect(await get('somewhere')).toMatchObject({ state: 24, city: undefined, district: undefined });
    expect(await get({ city: 5 })).toMatchObject({ state: 24, city: undefined });
  });

  it('url-encodes the id so it cannot change the path', async () => {
    const fetchMock = vi.fn(async () => json(200, {}));
    await make(fetchMock).getDelivery(auth, '../pickups?x=1');
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://app.bosta.test/api/v2/deliveries/business/..%2Fpickups%3Fx%3D1');
  });

  describe('searchDeliveries (Unconfirmed route)', () => {
    const request = { page: 2, limit: 50, from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-02-01T00:00:00Z') };

    it('POSTs a JSON body with the documented Authorization header and reads a wrapped list', async () => {
      const fetchMock = vi.fn(async () => json(200, { data: { deliveries: [{ _id: 'a1', state: { code: 45 }, type: 'SEND', cod: '120', createdAt: '2026-01-05T10:00:00Z' }, { nope: true }] } }));
      const page = await make(fetchMock).searchDeliveries(auth, request);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://app.bosta.test/api/v2/deliveries/search');
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>).Authorization).toBe('KEY-12345678');
      expect(JSON.parse(init.body as string)).toMatchObject({ pageId: 2, pageLimit: 50 });
      // one item could not be read: dropped from `deliveries`, still counted in `returned`
      expect(page.returned).toBe(2);
      expect(page.deliveries).toEqual([expect.objectContaining({ id: 'a1', state: 45, type: 'SEND', cod: 120, createdAt: new Date('2026-01-05T10:00:00Z') })]);
      expect(page.bytes).toBeGreaterThan(0);
    });

    it.each([
      ['a bare array', [{ _id: 'x', state: 24 }]],
      ['data as an array', { data: [{ _id: 'x', state: 24 }] }],
      ['data.list, as in the documented lists', { data: { list: [{ _id: 'x', state: 24 }] } }],
      ['deliveries at the top', { deliveries: [{ _id: 'x', state: 24 }] }],
    ])('reads %s', async (_name, body) => {
      const page = await make(vi.fn(async () => json(200, body))).searchDeliveries(auth, request);
      expect(page.deliveries).toHaveLength(1);
    });

    it('treats an answer that is not a list as unexpected, and maps refusals without leaking the key', async () => {
      await expect(make(vi.fn(async () => json(200, { message: 'ok' }))).searchDeliveries(auth, request)).rejects.toMatchObject({ kind: 'UNEXPECTED' });
      await expect(make(vi.fn(async () => json(403, { message: 'KEY-12345678' }))).searchDeliveries(auth, request)).rejects.toMatchObject({ kind: 'FORBIDDEN' });
      await expect(make(vi.fn(async () => json(404, {}))).searchDeliveries(auth, request)).rejects.toMatchObject({ kind: 'NOT_FOUND' });
    });
  });
});

describe('order numbers in a parcel\'s own text', () => {
  it('takes numbers that are written as an order, in English or Arabic', () => {
    expect(orderMentionsIn('2 shirts, order #1042')).toEqual(['1042']);
    expect(orderMentionsIn('Order no. EG-1042', '#1043 and #1042')).toEqual(['EG-1042', '1043', '1042']);
    expect(orderMentionsIn('طلب رقم ١٠٤٢')).toEqual(['1042']);
  });
  it('never takes a phone, a price, a size or an address', () => {
    for (const text of ['call 01001234567', '#01001234567', 'order 01001234567', '570 EGP', 'size 42, flat 1042', 'border 1042', null, 5, '']) expect(orderMentionsIn(text)).toEqual([]);
  });
});
