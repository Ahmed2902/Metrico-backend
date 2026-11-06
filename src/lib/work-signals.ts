import { Client } from 'pg';
import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { logger } from './logger.js';

type Task = () => Promise<boolean | void>;
const DAY_MS = 86_400_000;

export function listenerConnectionString(connectionString: string): string {
  const url = new URL(connectionString);
  // Supavisor transaction pooling cannot preserve LISTEN. Its session endpoint uses the same
  // project credentials on 5432. Other deployments can supply DATABASE_LISTENER_URL explicitly.
  if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') url.port = '5432';
  url.searchParams.delete('pgbouncer');
  return url.toString();
}

/** Durable signals carry only a task name/deadline. Domain queues retain payloads and leases. */
export class WorkSignals {
  private client: Client | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private pending = false;
  private readonly executing = new Map<string, Promise<void>>();
  private readonly rerun = new Set<string>();
  private stopped = true;
  private connected = false;
  private failures = 0;

  constructor(
    private readonly tasks: Record<string, Task>,
    private readonly daily: string[],
  ) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  health() {
    return {
      healthy: !this.stopped && this.connected,
      workers: [{ name: 'event-driven workers', healthy: this.connected, failures: this.failures }],
    };
  }

  async stop() {
    this.stopped = true;
    this.connected = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
    await this.running;
    await Promise.all(this.executing.values());
  }

  private async schedule(name: string, dueAt: Date) {
    await prisma.$executeRaw`SELECT metrico_schedule_work(${name}, ${dueAt}::timestamptz)`;
  }

  private async connect() {
    if (this.stopped) return;
    const client = new Client({
      connectionString: listenerConnectionString(env.DATABASE_LISTENER_URL ?? env.DATABASE_URL),
      connectionTimeoutMillis: env.DATABASE_POOL_CONNECTION_TIMEOUT_MS,
      application_name: 'metrico-work-signals',
      keepAlive: true,
    });
    this.client = client;
    const disconnected = () => {
      if (this.client !== client || this.stopped) return;
      this.client = null;
      this.connected = false;
      void client.end().catch(() => undefined);
      this.failures++;
      logger.error('Worker notification connection lost; reconnecting without queue polling');
      this.reconnectTimer = setTimeout(
        () => void this.connect(),
        Math.min(60_000, 1_000 * 2 ** Math.min(this.failures, 6)),
      );
    };
    client.on('error', disconnected);
    client.on('end', disconnected);
    client.on('notification', () => this.wake());
    try {
      await client.connect();
      await client.query('LISTEN metrico_work');
      if (this.stopped) {
        await client.end();
        return;
      }
      this.connected = true;
      this.failures = 0;
      // LISTEN first, then recover persisted deadlines and queues after restarts/disconnections.
      // Each domain processor already has durable atomic claims and expired-lease recovery.
      for (const name of Object.keys(this.tasks)) {
        if (!this.daily.includes(name)) await this.schedule(name, new Date());
      }
      for (const name of this.daily) {
        await prisma.$executeRaw`
          INSERT INTO "WorkerSignal" (name, "dueAt") VALUES (${name}, CURRENT_TIMESTAMP)
          ON CONFLICT (name) DO NOTHING
        `;
      }
      this.wake();
    } catch {
      disconnected();
    }
  }

  private wake() {
    if (this.stopped || !this.connected) return;
    this.pending = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.running) return;
    this.running = this.drain()
      .catch((err: unknown) => {
        logger.error({ err }, 'Could not dispatch signaled work');
        // Retry an actual failed dispatch, never scan healthy idle queues on an interval.
        if (!this.stopped) this.timer = setTimeout(() => this.wake(), 30_000);
      })
      .finally(() => {
        this.running = null;
        if (this.pending && !this.stopped) this.wake();
      });
  }

  private async execute(name: string) {
    try {
      const more = await this.tasks[name]!();
      // Preserve later retry/sync deadlines after the earliest signal was consumed. Queries run
      // once per actual batch, never on an idle interval.
      await prisma.$executeRaw`SELECT metrico_schedule_work(${name}, metrico_next_work_deadline(${name}))`;
      if (this.daily.includes(name)) await this.schedule(name, new Date(Date.now() + DAY_MS));
      if (more || this.rerun.delete(name)) await this.schedule(name, new Date());
    } catch (err) {
      logger.error({ err, task: name }, 'Signaled task failed; retry scheduled');
      await this.schedule(name, new Date(Date.now() + 60_000)).catch((error: unknown) =>
        logger.error({ err: error, task: name }, 'Could not persist task retry'),
      );
    }
  }

  private async drain() {
    do {
      this.pending = false;
      const due = await prisma.$queryRaw<{ name: string }[]>`
        DELETE FROM "WorkerSignal" WHERE name IN (
          SELECT name FROM "WorkerSignal" WHERE "dueAt" <= CURRENT_TIMESTAMP
          ORDER BY "dueAt" LIMIT 20 FOR UPDATE SKIP LOCKED
        ) RETURNING name
      `;
      for (const { name } of due) {
        if (!this.tasks[name] || this.stopped) continue;
        if (this.executing.has(name)) {
          this.rerun.add(name);
          continue;
        }
        // Slow reporting imports must not hold up incoming webhooks or purchase delivery.
        const work = this.execute(name).finally(() => {
          this.executing.delete(name);
          this.wake();
        });
        this.executing.set(name, work);
      }
      if (due.length) this.pending = true;
    } while (this.pending && !this.stopped);
    if (this.stopped) return;
    const [next] = await prisma.$queryRaw<
      { at: Date | null }[]
    >`SELECT MIN("dueAt") AS at FROM "WorkerSignal"`;
    if (next?.at) {
      const delay = Math.min(2_147_483_647, Math.max(0, next.at.getTime() - Date.now()));
      this.timer = setTimeout(() => this.wake(), delay);
    }
  }
}
