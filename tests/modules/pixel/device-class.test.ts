import { describe, expect, it } from 'vitest';
import { collectorDeviceClass } from '../../../src/modules/pixel/collector-context.js';
import { classifyDeviceClass } from '../../../src/modules/pixel/device-class.js';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD =
  'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const ANDROID_TABLET =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

describe('classifyDeviceClass', () => {
  it.each([
    [IPHONE, 'MOBILE'],
    [ANDROID_PHONE, 'MOBILE'],
    [IPAD, 'TABLET'],
    [ANDROID_TABLET, 'TABLET'],
    [WINDOWS, 'DESKTOP'],
    [MAC, 'DESKTOP'],
  ])('classifies %#', (agent, expected) => {
    expect(classifyDeviceClass(agent)).toBe(expected);
  });

  it('returns UNKNOWN, not a guess, for missing or unrecognised agents', () => {
    expect(classifyDeviceClass(undefined)).toBe('UNKNOWN');
    expect(classifyDeviceClass('')).toBe('UNKNOWN');
    expect(classifyDeviceClass('curl/8.0')).toBe('UNKNOWN');
  });
});

describe('collectorDeviceClass', () => {
  it('derives the class from the User-Agent header and returns nothing else', () => {
    expect(collectorDeviceClass({ headers: { 'user-agent': IPHONE } } as never)).toBe('MOBILE');
    expect(collectorDeviceClass({ headers: {} } as never)).toBe('UNKNOWN');
  });
});
