import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn(),
  clients: [] as EventEmitter[],
}));
vi.mock('pg', () => ({
  Client: class extends EventEmitter {
    constructor() {
      super();
      mocks.clients.push(this);
    }
    async connect() {}
    async query() {}
    async end() {}
  },
}));
vi.mock('../../src/lib/prisma.js', () => ({
  prisma: { $queryRaw: mocks.query, $executeRaw: mocks.execute },
}));
import { WorkSignals, listenerConnectionString } from '../../src/lib/work-signals.js';
let signals: WorkSignals;
let deadlines: Map<string, Date>;
beforeEach(() => {
  vi.useFakeTimers();
  deadlines = new Map();
  mocks.clients.length = 0;
  mocks.query.mockReset().mockImplementation(async (parts: TemplateStringsArray) => {
    if (parts.join('').includes('MIN'))
      return [
        {
          at: deadlines.size
            ? new Date(Math.min(...[...deadlines.values()].map((d) => d.getTime())))
            : null,
        },
      ];
    const due = [...deadlines].filter(([, at]) => at.getTime() <= Date.now());
    for (const [name] of due) deadlines.delete(name);
    return due.map(([name]) => ({ name }));
  });
  mocks.execute
    .mockReset()
    .mockImplementation(async (_parts: TemplateStringsArray, name: string, at: Date) => {
      if (!(at instanceof Date)) return 0;
      if (!deadlines.has(name) || deadlines.get(name)!.getTime() > at.getTime())
        deadlines.set(name, at);
      return 1;
    });
});
afterEach(async () => {
  await signals?.stop();
  vi.useRealTimers();
});
describe('notification-driven workers', () => {
  it('does not query or process idle queues on a clock interval', async () => {
    const task = vi.fn().mockResolvedValue(false);
    signals = new WorkSignals({ queue: task }, []);
    signals.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(1); // one startup recovery
    const count = mocks.query.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(task).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledTimes(count);
    deadlines.set('queue', new Date());
    mocks.clients[0]!.emit('notification', { payload: 'queue' });
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(2);
  });
  it('sleeps until a persisted retry deadline rather than polling for it', async () => {
    const task = vi.fn().mockResolvedValue(false);
    signals = new WorkSignals({ queue: task }, []);
    signals.start();
    await vi.advanceTimersByTimeAsync(0);
    deadlines.set('queue', new Date(Date.now() + 120_000));
    mocks.clients[0]!.emit('notification');
    await vi.advanceTimersByTimeAsync(0);
    const queries = mocks.query.mock.calls.length;
    await vi.advanceTimersByTimeAsync(119_999);
    expect(mocks.query).toHaveBeenCalledTimes(queries);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(2);
  });
  it('processes an incoming event while a reporting import is still running', async () => {
    let finish!: () => void;
    const report = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const webhook = vi.fn().mockResolvedValue(false);
    signals = new WorkSignals({ report, webhook }, []);
    signals.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledTimes(1);
    deadlines.set('webhook', new Date());
    mocks.clients[0]!.emit('notification');
    await vi.advanceTimersByTimeAsync(0);
    expect(webhook).toHaveBeenCalledTimes(2);
    finish();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('recovers persisted domain work after reconnecting the notification session', async () => {
    const task = vi.fn().mockResolvedValue(false);
    signals = new WorkSignals({ queue: task }, []);
    signals.start();
    await vi.advanceTimersByTimeAsync(0);
    mocks.clients[0]!.emit('error', new Error('disconnected'));
    expect(signals.health().healthy).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.clients).toHaveLength(2);
    expect(task).toHaveBeenCalledTimes(2);
    expect(signals.health().healthy).toBe(true);
  });

  it('selects the Supabase session endpoint for persistent notifications', () => {
    signals = new WorkSignals({}, []);
    expect(
      new URL(
        listenerConnectionString(
          'postgres://user:pass@aws-0-eu-west-1.pooler.supabase.com:6543/postgres?pgbouncer=true',
        ),
      ).port,
    ).toBe('5432');
  });
});
