/**
 * Keeps every tool answer small (AHM-222, 10.1). An AI client pays for every byte it reads, and a huge answer buries the
 * part that matters. Answers are built small by default (pages, limits); this is the backstop for the ones that are not.
 *
 * When the JSON is over the limit, the longest lists are halved (never below a few rows) until it fits, and the answer says
 * which lists were cut and how many rows each had, so the client asks for the next page instead of assuming it saw all rows.
 * If it still does not fit after shortening every list, the call fails with a message to narrow the question rather than
 * returning a cut-off, invalid answer.
 */
export const MAX_TOOL_RESPONSE_BYTES = 120_000;
const MIN_ROWS = 5;

export interface TruncatedList {
  path: string;
  returned: number;
  total: number;
}
export interface LimitedResponse {
  data: unknown;
  truncated: TruncatedList[];
  bytes: number;
}

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8');

interface ListRef {
  path: string;
  container: Record<string, unknown> | unknown[];
  key: string | number;
  length: number;
}

function collectLists(value: unknown, path: string, out: ListRef[], parent?: { c: Record<string, unknown> | unknown[]; k: string | number }) {
  if (Array.isArray(value)) {
    if (parent) out.push({ path: path || '$', container: parent.c, key: parent.k, length: value.length });
    value.forEach((item, index) => collectLists(item, `${path}[${index}]`, out, { c: value, k: index }));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      collectLists(child, path ? `${path}.${key}` : key, out, { c: value as Record<string, unknown>, k: key });
    }
  }
}

export function limitResponse(data: unknown, maxBytes: number = MAX_TOOL_RESPONSE_BYTES): LimitedResponse {
  let bytes = size(data);
  if (bytes <= maxBytes) return { data, truncated: [], bytes };

  // Work on a copy so the caller's object is never changed.
  const root: { value: unknown } = { value: structuredClone(data) };
  const original = new Map<string, number>();
  const cut = new Map<string, number>();

  for (let round = 0; round < 40 && bytes > maxBytes; round += 1) {
    const lists: ListRef[] = [];
    collectLists(root.value, '', lists, { c: root as unknown as Record<string, unknown>, k: 'value' });
    // The list that is longest is the likeliest to carry the weight; halve it.
    const shortenable = lists.filter((l) => l.length > MIN_ROWS).sort((a, b) => b.length - a.length);
    const target = shortenable[0];
    if (!target) break;
    const holder = target.container as Record<string, unknown>;
    const list = (holder as Record<string | number, unknown>)[target.key] as unknown[];
    if (!original.has(target.path)) original.set(target.path, list.length);
    const keep = Math.max(MIN_ROWS, Math.floor(list.length / 2));
    list.length = keep;
    cut.set(target.path, keep);
    bytes = size(root.value);
  }

  if (bytes > maxBytes) return { data: null, truncated: [], bytes };
  const truncated = [...cut.entries()].map(([path, returned]) => ({ path, returned, total: original.get(path) ?? returned }));
  return { data: root.value, truncated, bytes };
}
