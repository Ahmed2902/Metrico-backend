import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import type { PGlite, Transaction as PgTransaction } from '@electric-sql/pglite';
import {
  ColumnTypeEnum as C,
  type ColumnType,
  type SqlDriverAdapterFactory,
  type SqlQueryable,
  type SqlResultSet,
  type SqlQuery,
  type Transaction,
} from '@prisma/driver-adapter-utils';

// PostgreSQL OIDs -> Prisma's wire result types. No connection to a network database exists.
const types: Record<number, ColumnType> = {
  16: C.Boolean,
  17: C.Bytes,
  20: C.Int64,
  21: C.Int32,
  23: C.Int32,
  25: C.Text,
  700: C.Float,
  701: C.Double,
  1042: C.Text,
  1043: C.Text,
  1082: C.Date,
  1083: C.Time,
  1114: C.DateTime,
  1184: C.DateTime,
  1700: C.Numeric,
  114: C.Json,
  3802: C.Json,
  2950: C.Uuid,
  1000: C.BooleanArray,
  1005: C.Int32Array,
  1007: C.Int32Array,
  1009: C.TextArray,
  1015: C.TextArray,
  1016: C.Int64Array,
  1231: C.NumericArray,
  2951: C.UuidArray,
};
const info = { provider: 'postgres', adapterName: 'metrico-demo-pglite' } as const;
function value(v: unknown, oid: number): unknown {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (oid === 114 || oid === 3802) return JSON.stringify(v);
  if (oid === 20 || oid === 1700) return String(v);
  return v;
}
/** Longest the demo works before the rest of the process gets a turn. */
const TURN_MS = 8;
/** Rest between two turns of a demo that is filled before anyone asked: the pages of the app get more than half of the processor. */
export const REST_MS = 12;
/** Zero as soon as someone waits for it. */
export type Pace = { restMs: number; turn?: Promise<void> };
let turnStarted = 0;
/**
 * PGlite runs in this process and answers without any real waiting, so a row of its queries never lets anything else run: no page, no
 * health check. Every query therefore starts by handing over when the last turn was a while ago.
 */
async function giveWay(pace: Pace): Promise<void> {
  if (performance.now() - turnStarted < TURN_MS) return;
  // All who ask meanwhile wait for the same turn: each with one of its own would start the clock again without anything having run.
  await (pace.turn ??= (async () => {
    await (pace.restMs > 0 ? sleep(pace.restMs) : setImmediate());
    turnStarted = performance.now();
    pace.turn = undefined;
  })());
}

/** A statement that only reads and gives the same answer every time, until something is written. */
const READS = /^\s*(?:SELECT|WITH)\b/i;
const CHANGES = /\b(?:now\(|random\(|clock_timestamp|statement_timestamp|current_(?:date|time|timestamp)|localtime|nextval|setval|set_config|pg_|for\s+(?:no\s+key\s+)?(?:update|share|key)|insert\s+into|update\s+"|delete\s+from)/i;
/** Values kept for one dataset, about 30 MB. */
const MAX_CELLS = 400_000;

/**
 * The answers of a demo database. Nothing is written once it is filled, and its pages, its findings and its month closings ask for the
 * same store, switches and orders hundreds of times. Any write empties it.
 */
class Answers {
  private readonly kept = new Map<string, { result: SqlResultSet; cells: number }>();
  private readonly asked = new Map<string, { version: number; answer: Promise<SqlResultSet> }>();
  private cells = 0;
  private version = 0;

  static key(q: SqlQuery): string | null {
    return READS.test(q.sql) && !CHANGES.test(q.sql) ? `${q.sql}\n${JSON.stringify(q.args)}` : null;
  }
  forget() {
    this.version++;
    this.kept.clear();
    this.cells = 0;
  }
  /** The answer when it is known. A transaction asks only this: what is still being read may be waiting for that transaction to end. */
  known(key: string): SqlResultSet | null {
    const known = this.kept.get(key);
    if (!known) return null;
    this.kept.delete(key);
    this.kept.set(key, known);
    return copyOf(known.result);
  }
  async read(key: string, run: () => Promise<SqlResultSet>): Promise<SqlResultSet> {
    const known = this.known(key);
    if (known) return known;
    const { version } = this;
    // The same question asked a moment ago, with nothing written since: one answer for both.
    const asked = this.asked.get(key);
    if (asked?.version === version) return copyOf(await asked.answer);
    const answer = run();
    this.asked.set(key, { version, answer });
    try {
      const result = await answer;
      this.keep(key, version, result);
      return copyOf(result);
    } finally {
      if (this.asked.get(key)?.answer === answer) this.asked.delete(key);
    }
  }
  private keep(key: string, version: number, result: SqlResultSet) {
    const cells = (result.rows.length + 1) * result.columnNames.length;
    if (version !== this.version || this.kept.has(key) || cells >= MAX_CELLS / 4) return;
    this.kept.set(key, { result, cells });
    this.cells += cells;
    for (const [oldest, item] of this.kept) {
      if (this.cells <= MAX_CELLS) break;
      this.kept.delete(oldest);
      this.cells -= item.cells;
    }
  }
}
const copyOf = (result: SqlResultSet): SqlResultSet => ({ ...result, rows: result.rows.map((row) => [...row]) });

function queryable(db: PGlite | PgTransaction, inTurn: <T>(run: () => Promise<T>) => Promise<T>, answers: Answers, pace: Pace, transaction: boolean): SqlQueryable {
  /** What a transaction reads after it wrote are its own changes, which may still be taken back. */
  let wrote = false;
  const query = (q: SqlQuery) => inTurn(() => db.query<Record<string, unknown>>(
      q.sql,
      q.args.map((arg, i) => {
        if (arg === null) return null;
        const type = q.argTypes[i];
        if (type?.scalarType === 'datetime' && typeof arg === 'string') return new Date(arg);
        return arg;
      }),
    ));
  const writes = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } finally {
      wrote = true;
      answers.forget();
    }
  };
  return {
    ...info,
    async queryRaw(q) {
      const read = async () => {
        const r = await query(q);
        return {
          columnNames: r.fields.map((f) => f.name),
          columnTypes: r.fields.map((f) => types[f.dataTypeID] ?? C.Enum),
          rows: r.rows.map((row) => r.fields.map((f) => value(row[f.name], f.dataTypeID))),
        };
      };
      await giveWay(pace);
      const key = Answers.key(q);
      if (key === null) return writes(read);
      if (!transaction) return answers.read(key, read);
      return (wrote ? null : answers.known(key)) ?? read();
    },
    async executeRaw(q) {
      return writes(async () => (await query(q)).affectedRows ?? 0);
    },
  };
}
export function demoAdapter(db: PGlite, pace: Pace = { restMs: 0 }): SqlDriverAdapterFactory {
  // One at a time, as the engine does anyway: many reads asked for at once must also make way between each other. The queries of a
  // transaction are not in this line, or they would wait behind reads that wait for the transaction to end.
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(run: () => Promise<T>): Promise<T> => {
    const next = line.then(() => giveWay(pace)).then(run);
    line = next.catch(() => undefined);
    return next;
  };
  // A write in a transaction empties it at once. Reads from outside wait for the transaction, so none can bring back what was before.
  const answers = new Answers();
  const inTransaction = async <T>(run: () => Promise<T>): Promise<T> => {
    await giveWay(pace);
    return run();
  };
  return {
    ...info,
    async connect() {
      return {
        ...queryable(db, inLine, answers, pace, false),
        getConnectionInfo: () => ({ schemaName: 'public', supportsRelationJoins: false }),
        async executeScript(sql) {
          await db.exec(sql);
            answers.forget();
        },
        async dispose() {
          /* Dataset lifetime is owned by the bounded demo pool. */
        },
        async startTransaction() {
          let finish!: (commit: boolean) => void;
          let ready!: (tx: Transaction) => void;
          let fail!: (error: unknown) => void;
          const decision = new Promise<boolean>((resolve) => {
            finish = resolve;
          });
          const result = new Promise<Transaction>((resolve, reject) => {
            ready = resolve;
            fail = reject;
          });
          const rollback = new Error('demo transaction rollback');
          const work = db
            .transaction(async (tx) => {
              ready({
                ...queryable(tx, inTransaction, answers, pace, true),
                options: { usePhantomQuery: true },
                async commit() {
                  finish(true);
                  await work;
                },
                async rollback() {
                  finish(false);
                  await work;
                },
              });
              if (!(await decision)) throw rollback;
            })
            .catch((error) => {
              if (error !== rollback) {
                fail(error);
                throw error;
              }
            });
          // Avoid an unhandled rejection while the engine is handling a failed transaction.
          void work.catch(() => undefined);
          return result;
        },
      };
    },
  };
}
