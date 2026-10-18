import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
describe('retired advertising theme embed', () => {
  it('performs no network, storage or SDK operations, including on stores with another tracker', () => {
    const fetch = vi.fn();
    const tracker = vi.fn();
    const createElement = vi.fn();
    const source = readFileSync(
      'extensions/stride-browser-signals/assets/browser-signals.js',
      'utf8',
    );
    const window = { fbq: tracker };
    runInNewContext(source, { window, fetch, document: { createElement } });
    expect(fetch).not.toHaveBeenCalled();
    expect(tracker).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
    expect(window.fbq).toBe(tracker);
  });
});
