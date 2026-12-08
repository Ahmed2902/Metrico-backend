// AHM-229 load test: time the endpoints a merchant opens first against the store made by seed-large-store.sql.
//
//   STORE_ID=... ACCESS_TOKEN=... [BASE_URL=http://localhost:3001] node scripts/load-test/benchmark.mjs
//
// Each path is requested BENCHMARK_ITERATIONS times one after another (cold = first request, then warm), then the
// list of "heavy" paths is requested again with BENCHMARK_CONCURRENCY at once to see how they behave together.
// It prints a table and, with BENCHMARK_JSON_PATH, writes the numbers as JSON. It only reads; it changes nothing.
import { writeFile } from 'node:fs/promises';

const baseUrl = (process.env.BASE_URL ?? 'http://localhost:3001').replace(/\/$/, '');
const storeId = process.env.STORE_ID;
const accessToken = process.env.ACCESS_TOKEN;
const iterations = Number.parseInt(process.env.BENCHMARK_ITERATIONS ?? '10', 10);
const concurrency = Number.parseInt(process.env.BENCHMARK_CONCURRENCY ?? '5', 10);
const timeoutMs = Number.parseInt(process.env.BENCHMARK_TIMEOUT_MS ?? '60000', 10);
const jsonPath = process.env.BENCHMARK_JSON_PATH;
if (!storeId || !accessToken) throw new Error('STORE_ID and ACCESS_TOKEN are required');

const s = `/v1/stores/${encodeURIComponent(storeId)}`;

/** The screens a merchant opens first, plus the long-range ones that touch the most rows. */
const cases = [
  { name: 'dashboard 30d', path: `${s}/analytics/dashboard?days=30` },
  { name: 'report 30d', path: `${s}/analytics/report?days=30` },
  { name: 'unified home 30d', path: `${s}/analytics/unified/home?days=30` },
  { name: 'analytics overview 30d', path: `${s}/analytics/overview?days=30` },
  { name: 'analytics overview 365d', path: `${s}/analytics/overview?days=365` },
  { name: 'performance daily 365d', path: `${s}/analytics/performance?days=365` },
  { name: 'products 30d', path: `${s}/analytics/products?days=30&page=1&limit=50` },
  { name: 'product leaderboard 30d', path: `${s}/analytics/products/leaderboard?days=30` },
  { name: 'analytics customers 30d', path: `${s}/analytics/customers?days=30` },
  { name: 'advertising unified 30d', path: `${s}/analytics/advertising/unified?days=30` },
  { name: 'advertising unified 365d', path: `${s}/analytics/advertising/unified?days=365` },
  { name: 'campaigns 30d', path: `${s}/analytics/advertising/unified/campaigns?days=30` },
  { name: 'business performance 30d', path: `${s}/business-performance?days=30` },
  { name: 'business performance 365d', path: `${s}/business-performance?days=365` },
  { name: 'money 30d', path: `${s}/business-performance/money?days=30` },
  { name: 'delivery overview 30d', path: `${s}/delivery/overview?days=30` },
  { name: 'shipment health', path: `${s}/shipments/health` },
  { name: 'customers list', path: `${s}/customers` },
  { name: 'inventory', path: `${s}/analytics/inventory?days=30&page=1&limit=50` },
  { name: 'advisor feed', path: `${s}/findings?status=OPEN&page=1&pageSize=20` },
  { name: 'sync health', path: `${s}/sync-health` },
  { name: 'setup status', path: `${s}/setup` },
  { name: 'audit history', path: `${s}/audit?limit=50` },
  { name: 'team members', path: `${s}/members` },
];

async function timed(path) {
  const started = performance.now();
  try {
    const res = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.arrayBuffer();
    return { ms: performance.now() - started, status: res.status, bytes: body.byteLength };
  } catch (error) {
    return { ms: performance.now() - started, status: 0, bytes: 0, error: String(error?.name ?? error) };
  }
}

const pct = (sorted, q) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]);
const round = (n) => Math.round(n);

const results = [];
for (const c of cases) {
  const samples = [];
  for (let i = 0; i < iterations; i += 1) samples.push(await timed(c.path));
  const ok = samples.filter((x) => x.status >= 200 && x.status < 300);
  const warm = ok.slice(1).map((x) => x.ms).sort((a, b) => a - b);
  results.push({
    name: c.name,
    path: c.path,
    status: samples.map((x) => x.status).join(',').replace(/(\d+)(,\1)+/g, '$1 x' + samples.length),
    coldMs: round(samples[0].ms),
    p50Ms: round(pct(warm, 0.5)),
    p95Ms: round(pct(warm, 0.95)),
    maxMs: round(Math.max(...samples.map((x) => x.ms))),
    kb: round((ok[0]?.bytes ?? 0) / 1024),
    failures: samples.length - ok.length,
  });
}

// The same paths, several at once, the way a busy merchant with the app open in a few tabs would.
const concurrent = [];
const queue = cases.map((c) => c.path);
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    for (;;) {
      const path = queue.shift();
      if (!path) return;
      const r = await timed(path);
      concurrent.push(r.ms);
    }
  }),
);
concurrent.sort((a, b) => a - b);

const pad = (v, n) => String(v).padEnd(n);
console.log(`${pad('endpoint', 30)}${pad('status', 12)}${pad('cold', 8)}${pad('p50', 8)}${pad('p95', 8)}${pad('max', 8)}${pad('KB', 8)}fail`);
for (const r of results) console.log(`${pad(r.name, 30)}${pad(r.status, 12)}${pad(r.coldMs, 8)}${pad(r.p50Ms, 8)}${pad(r.p95Ms, 8)}${pad(r.maxMs, 8)}${pad(r.kb, 8)}${r.failures}`);
console.log(`\nat ${concurrency} at once, all ${cases.length} paths: p50 ${round(pct(concurrent, 0.5))} ms, p95 ${round(pct(concurrent, 0.95))} ms, max ${round(concurrent[concurrent.length - 1])} ms`);

if (jsonPath) await writeFile(jsonPath, JSON.stringify({ baseUrl, iterations, concurrency, results, concurrentMs: { p50: round(pct(concurrent, 0.5)), p95: round(pct(concurrent, 0.95)) } }, null, 2));
