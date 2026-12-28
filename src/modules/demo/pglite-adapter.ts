import { setImmediate } from 'node:timers/promises';
import type { PGlite, Transaction as PgTransaction } from '@electric-sql/pglite';
import {
  ColumnTypeEnum as C,
  type ColumnType,
  type SqlDriverAdapterFactory,
  type SqlQueryable,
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
let turnStarted = 0;
/**
 * PGlite runs in this process and answers without any real waiting, so a row of its queries never lets anything else run: no page, no
 * health check. Every query therefore starts by handing over when the last turn was a while ago.
 */
export async function giveWay(): Promise<void> {
  if (performance.now() - turnStarted < TURN_MS) return;
  await setImmediate();
  turnStarted = performance.now();
}

function queryable(db: PGlite | PgTransaction, inTurn: <T>(run: () => Promise<T>) => Promise<T>): SqlQueryable {
  const query = (q: SqlQuery) => inTurn(() => db.query<Record<string, unknown>>(
      q.sql,
      q.args.map((arg, i) => {
        if (arg === null) return null;
        const type = q.argTypes[i];
        if (type?.scalarType === 'datetime' && typeof arg === 'string') return new Date(arg);
        return arg;
      }),
    ));
  return {
    ...info,
    async queryRaw(q) {
      const r = await query(q);
      return {
        columnNames: r.fields.map((f) => f.name),
        columnTypes: r.fields.map((f) => types[f.dataTypeID] ?? C.Enum),
        rows: r.rows.map((row) => r.fields.map((f) => value(row[f.name], f.dataTypeID))),
      };
    },
    async executeRaw(q) {
      return (await query(q)).affectedRows ?? 0;
    },
  };
}
export function demoAdapter(db: PGlite): SqlDriverAdapterFactory {
  // One at a time, as the engine does anyway: many reads asked for at once must also make way between each other. The queries of a
  // transaction are not in this line, or they would wait behind reads that wait for the transaction to end.
  let line: Promise<unknown> = Promise.resolve();
  const inLine = <T>(run: () => Promise<T>): Promise<T> => {
    const next = line.then(giveWay).then(run);
    line = next.catch(() => undefined);
    return next;
  };
  const inTransaction = async <T>(run: () => Promise<T>): Promise<T> => {
    await giveWay();
    return run();
  };
  return {
    ...info,
    async connect() {
      return {
        ...queryable(db, inLine),
        getConnectionInfo: () => ({ schemaName: 'public', supportsRelationJoins: false }),
        async executeScript(sql) {
          await db.exec(sql);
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
                ...queryable(tx, inTransaction),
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
