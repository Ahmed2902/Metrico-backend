/**
 * What may be stored in an audit entry's metadata (AHM-228). The rule is a short allowlist of shapes, plus a blocklist of key
 * names that are dropped wherever they appear. Credentials, tokens, raw bodies, customer fields and contact details never get in,
 * even if a caller passes them by mistake.
 */
const BLOCKED_KEY = /token|secret|password|passwd|authorization|cookie|credential|ciphertext|api[_-]?key|private|signature|payload|raw|body|card|iban|account[_-]?number|email|phone|address|customer|buyer|name$/i;
const MAX_KEYS = 20;
const MAX_ITEMS = 20;
const MAX_DEPTH = 3;
const MAX_STRING = 200;

export function redactMetadata(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const cleaned = clean(input, 0);
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) && Object.keys(cleaned).length > 0 ? (cleaned as Record<string, unknown>) : null;
}

function clean(value: unknown, depth: number): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((item) => clean(item, depth + 1)).filter((item) => item !== undefined);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
      if (BLOCKED_KEY.test(key)) continue;
      const kept = clean(item, depth + 1);
      if (kept !== undefined) out[key] = kept;
    }
    return out;
  }
  return undefined;
}
