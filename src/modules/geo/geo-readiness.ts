export type GeoIssue = { code: string; severity: 'IMPROVE' | 'CHECK'; message: string };
export type CatalogProduct = {
  id: string;
  title: string;
  handle: string | null;
  vendor: string | null;
  productType: string | null;
  status: string;
  rawJson: unknown;
  variants: ReadonlyArray<{ price: unknown; availableForSale: boolean }>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
function textFromHtml(value: unknown): string {
  return string(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|quot|lt|gt);/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function hasImage(raw: Record<string, unknown>): boolean {
  const preview = record(record(raw.featuredMedia)?.preview);
  if (string(record(preview?.image)?.url)) return true;
  const featured = record(raw.featuredImage) ?? record(raw.image);
  if (string(featured?.url) || string(featured?.src)) return true;
  const images = raw.images;
  if (Array.isArray(images)) return images.length > 0;
  const connection = record(images);
  return (
    (Array.isArray(connection?.edges) && connection.edges.length > 0) ||
    (Array.isArray(connection?.nodes) && connection.nodes.length > 0)
  );
}

export function auditCatalogProduct(product: CatalogProduct) {
  const issues: GeoIssue[] = [];
  const raw = record(product.rawJson);
  const hasField = (key: string) =>
    Boolean(raw && Object.hasOwn(raw, key) && raw[key] !== undefined);
  const descriptionEvidence = ['descriptionHtml', 'description', 'body_html'].some(hasField);
  const imageEvidence = ['featuredMedia', 'featuredImage', 'image', 'images'].some(hasField);
  const seo = record(raw?.seo);
  const add = (code: string, message: string) =>
    issues.push({ code, severity: 'IMPROVE' as const, message });

  if (!product.handle) add('HANDLE', 'Add a stable, descriptive product URL handle in Shopify.');
  if (product.title.trim().length < 12)
    add('TITLE', 'Use a specific product title with enough detail to distinguish this item.');
  if (!product.productType) add('TYPE', 'Set a useful Shopify product category or type.');
  if (!product.vendor) add('BRAND', 'Set the actual product vendor or brand, where applicable.');
  if (
    !product.variants.some(
      (variant) =>
        variant.price !== null && variant.price !== undefined && Number(variant.price) > 0,
    )
  )
    add('PRICE', 'Check that a valid purchasable variant price is synchronized.');
  if (raw) {
    const description = textFromHtml(raw.descriptionHtml ?? raw.description ?? raw.body_html);
    if (descriptionEvidence && description.length < 80)
      add(
        'DESCRIPTION',
        'Expand the product description with factual specifications, intended use, and differentiators.',
      );
    if (imageEvidence && !hasImage(raw))
      add(
        'IMAGE',
        'Add a clear product image with accurate product imagery and accessible alt text in the storefront.',
      );
    if (seo && !string(seo.description))
      add('SEO_DESCRIPTION', 'Consider a distinct, factual Shopify search-engine description.');
  }
  return {
    id: product.id,
    title: product.title,
    handle: product.handle,
    status: product.status,
    issueCount: issues.length,
    issues,
    catalogEvidenceAvailable: descriptionEvidence && imageEvidence,
    limitations: [
      ...(!descriptionEvidence
        ? ['Product description evidence was not synchronized; that check was not scored.']
        : []),
      ...(!imageEvidence
        ? ['Product image evidence was not synchronized; that check was not scored.']
        : []),
    ],
  };
}

export type AiReferralSource =
  'ChatGPT' | 'Perplexity' | 'Gemini' | 'Copilot' | 'Claude' | 'Other AI';

function hostname(value: string | null): string {
  if (!value) return '';
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}
function hostMatches(host: string, root: string) {
  return host === root || host.endsWith('.' + root);
}
/** Only clear AI referrers or explicit AI UTM tags. Google organic is NOT Google AI. */
export function identifyAiReferral(touch: {
  referrerUrl: string | null;
  utmSource: string | null;
}): AiReferralSource | null {
  const host = hostname(touch.referrerUrl);
  if (hostMatches(host, 'chatgpt.com') || hostMatches(host, 'chat.openai.com')) return 'ChatGPT';
  if (hostMatches(host, 'perplexity.ai')) return 'Perplexity';
  if (hostMatches(host, 'gemini.google.com')) return 'Gemini';
  if (hostMatches(host, 'copilot.microsoft.com')) return 'Copilot';
  if (hostMatches(host, 'claude.ai')) return 'Claude';
  if (hostMatches(host, 'poe.com') || hostMatches(host, 'you.com')) return 'Other AI';
  const utm = (touch.utmSource ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const values: Record<string, AiReferralSource> = {
    chatgpt: 'ChatGPT',
    openai: 'ChatGPT',
    perplexity: 'Perplexity',
    gemini: 'Gemini',
    copilot: 'Copilot',
    microsoft_copilot: 'Copilot',
    claude: 'Claude',
    poe: 'Other AI',
  };
  return Object.hasOwn(values, utm) ? values[utm]! : null;
}
