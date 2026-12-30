import type { RequestHandler } from 'express';
import { AppError } from '../../errors/app-error.js';
import { demoContext } from '../../lib/data-mode.js';
import { DEMO_SCENARIOS, type DemoScenario } from './demo.courier.js';
import { acquireDemoDataset } from './demo.service.js';
import { DEMO_HISTORY_DAYS } from './demo.config.js';
import { demoWasOpened } from './demo.warmup.js';

export const rejectDemoMutations: RequestHandler = (req, _res, next) => {
  const mode = req.header('x-metrico-data-mode');
  if (mode && mode !== 'live' && mode !== 'demo')
    throw new AppError('Invalid data mode.', 400, 'INVALID_DATA_MODE');
  // What-if scenarios and the preview of an expense or a salary are a POST only because they carry a body; they read and save nothing.
  const readOnlyPost = req.method === 'POST' && /^\/v1\/stores\/[^/]+\/(?:business-performance\/what-if\/scenarios|costs\/(?:expenses|salaries)\/preview)$/.test(req.path);
  if (mode === 'demo' && !readOnlyPost && !['GET', 'HEAD', 'OPTIONS'].includes(req.method))
    throw new AppError(
      'Demo data is read-only. Switch to Live Data to make changes.',
      409,
      'DEMO_READ_ONLY',
    );
  if (
    mode === 'demo' &&
    req.method !== 'OPTIONS' &&
    !/^\/v1\/stores\/[^/]+\/(?:analytics(?:\/|$)|intelligence(?:\/|$)|commerce(?:\/|$)|findings(?:\/|$)|ads(?:\/|$)|inventory(?:\/|$)|business-performance(?:\/|$)|delivery(?:\/|$)|shipments(?:\/|$)|costs(?:\/|$)|regions(?:\/|$)|customers(?:\/|$)|advisor(?:\/|$)|orders(?:\/|$)|tracking(?:\/|$)|event-delivery\/?$|creatives(?:\/|$)|business-brain(?:\/|$)|pixel\/(?:analytics|attribution|sessions|journeys)(?:\/|$)|integrations\/(?:bosta\/status|payment-gateways)\/?$|reports(?:\/|$)|report-links(?:\/|$)|report-schedules(?:\/|$)|exports(?:\/|$)|data-quality\/?$|memory\/?$|audit(?:\/catalogue)?\/?$|urgent-alerts\/?$|sync-health\/?$|integrations\/shopify\/(?:summary|products|inventory|orders|locations)(?:\/|$))/.test(
      req.path,
    )
  ) {
    throw new AppError(
      'This page uses live account settings. Switch to Live Data to continue.',
      409,
      'DEMO_UNSUPPORTED_SURFACE',
    );
  }
  next();
};

const noticed = new Map<string, number>();
function firstOfTheHour(key: string): boolean {
  const now = Date.now();
  if (now - (noticed.get(key) ?? 0) < 3_600_000) return false;
  noticed.set(key, now);
  for (const [old, at] of noticed) if (now - at >= 3_600_000) noticed.delete(old);
  return true;
}

/** Mount AFTER real authentication, store membership and subscription checks. */
export const demoDataMiddleware: RequestHandler = async (req, res, next) => {
  res.vary('X-Metrico-Data-Mode');
  res.vary('X-Metrico-Demo-Scenario');
  if (req.header('x-metrico-data-mode') !== 'demo') {
    next();
    return;
  }
  const requested = req.header('x-metrico-demo-scenario') ?? 'no-courier';
  if (!DEMO_SCENARIOS.includes(requested as DemoScenario)) throw new AppError('Invalid demo scenario.', 400, 'INVALID_DEMO_SCENARIO');
  const scenario = requested as DemoScenario;
  const storeId = req.context.storeId!;
  const dataset = await acquireDemoDataset(storeId, scenario);
  if (firstOfTheHour(`${storeId}:${scenario}`)) demoWasOpened(storeId, scenario);
  // A query may still be running when the client closes. Release after the response finishes;
  // on a disconnected request allow the normal handler/error middleware to finish before eviction.
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      dataset.release();
    }
  };
  res.once('finish', release);
  res.once('close', () => {
    if (res.writableFinished) release();
  });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Metrico-Data-Mode', 'demo');
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const metadata = {
      mode: 'DEMO',
      simulated: true,
      readOnly: true,
      label: 'Demo',
      scenario,
      historyDays: DEMO_HISTORY_DAYS,
      productSource: 'CURRENT_STORE_SHOPIFY_CATALOG',
    };
    const result = json(
      Array.isArray(body)
        ? { items: body, dataMode: { ...metadata, responseShape: 'ARRAY' } }
        : body && typeof body === 'object'
          ? { ...body, dataMode: metadata }
          : body,
    );
    release();
    return result;
  };
  demoContext.run({ client: dataset.client }, next);
};

