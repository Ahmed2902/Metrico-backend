import { logger } from '../../lib/logger.js';
import { DEMO_SCENARIOS, type DemoScenario } from './demo.courier.js';
import { demoCatalogRepository } from './demo.repository.js';
import { prepareDemoDataset } from './demo.service.js';

/** Stores whose demo is kept ready. Each takes some 100 MB of disk for its two scenarios. */
const STORES = 2;
const FIRST_MS = 20_000;
const EVERY_MS = 15 * 60_000;
/** Filling takes the processor for half a minute, and whoever just opened a demo is looking at its pages. */
const OTHER_SCENARIO_MS = 2 * 60_000;

type Wanted = { storeId: string; scenario: DemoScenario };
let waiting: Wanted[] = [];
let working: Promise<void> | null = null;

/** One after the other, in the background. A failure is logged and never reaches anyone: opening the demo fills it as before. */
function work(): Promise<void> {
  working ??= (async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      try {
        const started = Date.now();
        if ((await prepareDemoDataset(next.storeId, next.scenario)) === 'FILLED') logger.info({ ...next, ms: Date.now() - started }, 'Demo data prepared');
      } catch (error) {
        logger.warn({ err: error, ...next }, 'Demo data could not be prepared');
      }
    }
  })().finally(() => {
    working = null;
  });
  return working;
}

export function prepareSoon(wanted: Wanted[]): Promise<void> {
  waiting = [...waiting.filter((w) => !wanted.some((n) => n.storeId === w.storeId && n.scenario === w.scenario)), ...wanted];
  return work();
}

/** Someone opened a demo: remember it, and a little later fill the other scenario, which is one click away. */
export function demoWasOpened(storeId: string, scenario: DemoScenario): void {
  void demoCatalogRepository.opened(storeId, new Date()).catch((error: unknown) => logger.warn({ err: error, storeId }, 'Demo use could not be remembered'));
  setTimeout(() => void prepareSoon(DEMO_SCENARIOS.filter((other) => other !== scenario).map((other) => ({ storeId, scenario: other }))), OTHER_SCENARIO_MS).unref();
}

/** The demos most likely to be opened, for today. */
export async function prepareLikelyDemos(): Promise<void> {
  const stores = await demoCatalogRepository.likelyToOpen(STORES);
  await prepareSoon(stores.flatMap(({ id }) => DEMO_SCENARIOS.map((scenario) => ({ storeId: id, scenario }))));
}

/** After a release, and regularly for a new store and a new day. Runs in the process that answers the pages, which holds the datasets. */
export function startDemoWarmup(): void {
  const run = () => void prepareLikelyDemos().catch((error: unknown) => logger.warn({ err: error }, 'Demo data could not be prepared'));
  setTimeout(run, FIRST_MS).unref();
  setInterval(run, EVERY_MS).unref();
}
