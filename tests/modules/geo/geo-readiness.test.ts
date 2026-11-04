import { describe, expect, it } from 'vitest';
import { auditCatalogProduct, identifyAiReferral } from '../../../src/modules/geo/geo-readiness.js';

const base = {
  id: 'product-id', title: 'Ceramic coffee mug 300ml', handle: 'ceramic-mug',
  vendor: 'Example', productType: 'Mugs', status: 'ACTIVE',
  variants: [{ price: 29, availableForSale: true }],
};
describe('GEO product evidence', () => {
  it('flags specific, observable gaps without claiming a search rank', () => {
    const result = auditCatalogProduct({ ...base, rawJson: {
      descriptionHtml: '<p>Short</p>', images: [], seo: { description: '' },
    } });
    expect(result.issues.map(x => x.code)).toEqual(['DESCRIPTION', 'IMAGE', 'SEO_DESCRIPTION']);
    expect(result).not.toHaveProperty('ranking');
  });
  it('does not manufacture description and image failures when sync payload is absent', () => {
    const result = auditCatalogProduct({ ...base, rawJson: null });
    expect(result.catalogEvidenceAvailable).toBe(false);
    expect(result.issues).toHaveLength(0);
  });
});
describe('AI referrer classification', () => {
  it.each([
    ['https://chatgpt.com/share/test', null, 'ChatGPT'],
    ['https://www.perplexity.ai/search?q=foo', null, 'Perplexity'],
    ['https://gemini.google.com/app', null, 'Gemini'],
    ['https://copilot.microsoft.com/', null, 'Copilot'],
    ['https://claude.ai/chat', null, 'Claude'],
    [null, 'chatgpt', 'ChatGPT'],
    ['https://www.google.com/search?q=mug', null, null],
    [null, 'google_ai', null],
    ['https://fakechatgpt.com/', null, null],
    ['not a url', null, null],
  ])('classifies only explicit AI evidence %s', (referrerUrl, utmSource, expected) => {
    expect(identifyAiReferral({ referrerUrl, utmSource })).toBe(expected);
  });
});
