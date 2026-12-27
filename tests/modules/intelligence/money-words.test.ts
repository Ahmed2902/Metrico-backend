import { describe, expect, it } from 'vitest';
import { moneyWords } from '../../../src/modules/intelligence/findings/finding-registry.js';

describe('money in the words of a finding', () => {
  it.each([
    ['worth 99541.2 EGP a week', 'worth 99,541 EGP a week'],
    ['about 69640 EGP and 3242.68 EGP', 'about 69,640 EGP and 3,243 EGP'],
    ['8,394 EGP stays', '8,394 EGP stays'],
    ['1,234.56 EGP', '1,235 EGP'],
    ['each unit leaves 34.5 EGP', 'each unit leaves 34.5 EGP'],
    ['order 10442 and 12000 USD', 'order 10442 and 12000 USD'],
  ])('%s', (text, expected) => {
    expect(moneyWords(text, ['EGP', null, undefined])).toBe(expected);
  });
});
