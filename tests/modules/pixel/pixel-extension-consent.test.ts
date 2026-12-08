import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { extractStorefrontAttribution } from '../../../src/modules/tracking-core/privacy/pixel.privacy.js';

async function pixel(
  privacy: Record<string, boolean>,
  storage = new Map<string, string>(),
  pauseSessionWrite = false,
  blocked?: 'getItem' | 'setItem' | 'removeItem' | 'cookie' | 'all',
) {
  function checkStorage(method: string) {
    if (blocked === method || blocked === 'all') throw new Error('Storage access denied');
  }
  const subscriptions = new Map<string, (event: unknown) => void>();
  let resumeSession: () => void = () => undefined;
  const sessionGate = pauseSessionWrite
    ? new Promise<void>((resolve) => {
        resumeSession = resolve;
      })
    : Promise.resolve();
  const timers: Array<() => void> = [];
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  let registered: Promise<void> | undefined;
  let update: (event: unknown) => void = () => undefined;
  const source = readFileSync(
    new URL('../../../extensions/stride-pixel/src/index.js', import.meta.url),
    'utf8',
  ).replace(/^import[^\n]+\n/, '');
  runInNewContext(source, {
    URL,
    Promise,
    Date,
    JSON,
    fetch,
    setTimeout: (callback: () => void) => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout: () => undefined,
    register: (callback: (context: unknown) => Promise<void>) => {
      registered = callback({
        init: { customerPrivacy: privacy },
        analytics: {
          subscribe: (name: string, handler: (event: unknown) => void) =>
            subscriptions.set(name, handler),
        },
        customerPrivacy: {
          subscribe: (_: string, handler: (event: unknown) => void) => {
            update = handler;
          },
        },
        browser: {
          localStorage: {
            getItem: async (key: string) => {
              checkStorage('getItem');
              return storage.get(key) ?? null;
            },
            setItem: async (key: string, value: string) => {
              checkStorage('setItem');
              storage.set(key, value);
            },
            removeItem: async (key: string) => {
              checkStorage('removeItem');
              storage.delete(key);
            },
          },
          cookie: {
            get: async (key: string) => {
              checkStorage('cookie');
              return key === '_fbp' ? 'fb.1.1790985600000.123' : undefined;
            },
          },
          sessionStorage: {
            getItem: async (key: string) => {
              checkStorage('getItem');
              return storage.get(key) ?? null;
            },
            setItem: async (key: string, value: string) => {
              checkStorage('setItem');
              if (key === 'stride_pixel_session_id') await sessionGate;
              storage.set(key, value);
            },
            removeItem: async (key: string) => {
              checkStorage('removeItem');
              storage.delete(key);
            },
          },
        },
        settings: {
          collectorUrl: 'https://collector.test',
          installationId: 'test',
          collectorToken: 'test-token',
        },
      });
    },
  });
  await registered;
  return {
    fetch,
    update,
    storage,
    resumeSession,
    eventRequests: () =>
      fetch.mock.calls.filter((call) => JSON.parse(call[1].body).events.length > 0),
    withdrawals: () => fetch.mock.calls.filter((call) => JSON.parse(call[1].body).withdrawal),
    event: async (overrides: Record<string, unknown> = {}) => {
      subscriptions.get(typeof overrides.name === 'string' ? overrides.name : 'page_viewed')!({
        id: 'test-event',
        name: 'page_viewed',
        timestamp: new Date().toISOString(),
        clientId: 'visitor-test',
        context: { document: { location: { href: 'https://store.test/?fbclid=click' } } },
        ...overrides,
      });
      // Allow the extension's serial handling and storage promises to complete.
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    flush: async () => {
      for (const timer of timers.splice(0)) timer();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

describe('consent-gated analytics and first-party attribution pixel', () => {
  it.each([
    { analyticsProcessingAllowed: true, marketingAllowed: false, saleOfDataAllowed: false },
    { analyticsProcessingAllowed: true, marketingAllowed: true, saleOfDataAllowed: false },
  ])('never enables advertising or browser matching under %j', async (privacy) => {
    const extension = await pixel(privacy);
    await extension.event();
    await extension.flush();
    const events = extension.eventRequests().flatMap((call) => JSON.parse(call[1].body).events);
    expect(events).toHaveLength(1);
    expect(events[0].adSharingAllowed).toBe(false);
    expect(events[0].browserMatch).toBeUndefined();
    expect([...extension.storage.keys()].some((k) => k.startsWith('stride_browser_batch'))).toBe(
      false,
    );
  });
  it('retains all UTMs, Meta hierarchy IDs, click ID and browser evidence with all permissions', async () => {
    const extension = await pixel({
      analyticsProcessingAllowed: true,
      marketingAllowed: true,
      saleOfDataAllowed: true,
    });
    await extension.event({
      context: {
        document: {
          location: {
            href: 'https://store.test/products/a?utm_source=facebook&utm_medium=paid&utm_campaign=spring&utm_content=video&utm_term=shoes&fbclid=click123&stride_meta_campaign_id=11&stride_meta_adset_id=22&stride_meta_ad_id=33',
          },
        },
        navigator: { userAgent: 'Browser/1' },
      },
    });
    await extension.flush();
    const event = JSON.parse(extension.eventRequests()[0]![1].body).events[0];
    expect(event.adSharingAllowed).toBe(true);
    expect(event.attribution).toMatchObject({
      utmSource: 'facebook',
      utmMedium: 'paid',
      utmCampaign: 'spring',
      utmContent: 'video',
      utmTerm: 'shoes',
      metaClickId: 'click123',
      metaCampaignExternalId: '11',
      metaAdSetExternalId: '22',
      metaAdExternalId: '33',
    });
    expect(event.browserMatch).toMatchObject({
      fbp: expect.stringContaining('fb.1.'),
      userAgent: 'Browser/1',
    });
    expect(event.pageUrl).toBe('https://store.test/products/a');
  });
  it.each([
    'https://store.test/?fbclid=AbC123_xYz-Q&gclid=' + 'A'.repeat(513),
    'https://store.test/?fbclid=null&gclid=undefined&ttclid=__CLICKID__',
    'https://store.test/?fbclid={{fbclid}}&gbraid=0AAAAAB&wbraid=CjkKCQ&utm_source=meta',
    'https://store.test/?ttclid=E.C.P.abcDEF&fbclid=first&fbclid=second',
  ])('treats click IDs exactly like the server for %s', async (href) => {
    const extension = await pixel({
      analyticsProcessingAllowed: true,
      marketingAllowed: true,
      saleOfDataAllowed: true,
    });
    await extension.event({ context: { document: { location: { href } } } });
    await extension.flush();
    const event = JSON.parse(extension.eventRequests()[0]![1].body).events[0];
    expect(event.attribution ?? {}).toEqual(extractStorefrontAttribution(href));
  });

  it('strips queued matching after marketing consent is withdrawn', async () => {
    const extension = await pixel({
      analyticsProcessingAllowed: true,
      marketingAllowed: true,
      saleOfDataAllowed: true,
    });
    await extension.event();
    extension.update({
      customerPrivacy: {
        analyticsProcessingAllowed: true,
        marketingAllowed: false,
        saleOfDataAllowed: false,
      },
    });
    await extension.flush();
    const event = JSON.parse(extension.eventRequests()[0]![1].body).events[0];
    expect(event.adSharingAllowed).toBe(false);
    expect(event.browserMatch).toBeUndefined();
    expect(extension.withdrawals().length).toBeGreaterThan(0);
  });
  it('does not send analytics without analytics permission', async () => {
    const extension = await pixel({ analyticsProcessingAllowed: false });
    await extension.event();
    await extension.flush();
    expect(extension.eventRequests()).toHaveLength(0);
  });
  it('drops queued analytics when analytics consent is withdrawn', async () => {
    const extension = await pixel({ analyticsProcessingAllowed: true });
    await extension.event();
    extension.update({ customerPrivacy: { analyticsProcessingAllowed: false } });
    await extension.flush();
    expect(extension.eventRequests()).toHaveLength(0);
  });
  it.each(['getItem', 'setItem', 'removeItem', 'cookie', 'all'] as const)(
    'keeps consented checkout analytics working when %s is blocked',
    async (blocked) => {
      const extension = await pixel(
        { analyticsProcessingAllowed: true },
        new Map(),
        false,
        blocked,
      );
      await extension.event({
        name: 'checkout_completed',
        data: { checkout: { token: 'checkout-proof', order: { id: '123' } } },
      });
      await extension.flush();
      const events = extension.eventRequests().flatMap((call) => JSON.parse(call[1].body).events);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventName: 'CHECKOUT_COMPLETED',
        adSharingAllowed: false,
        anonymousVisitorId: 'visitor-test',
      });
      expect(events[0].browserMatch).toBeUndefined();
    },
  );
});
