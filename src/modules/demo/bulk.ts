import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.js';

/** Rows in one statement. More would hold up the rest of the process for longer than a moment. */
const ROWS = 1000;

type Row = Record<string, unknown>;
type Column = { name: string; type: string; needed: boolean };

/**
 * The same client, whose `createMany` hands PostgreSQL the rows as one JSON value. Prisma makes a parameter of every field, and that took
 * more than half of the time to fill a demo store. What Prisma fills in by itself, an id and `updatedAt`, is filled in here.
 */
export function withBulkWrites(client: PrismaClient): PrismaClient {
  const columns = new Map<string, Promise<Column[]>>();
  const columnsOf = (table: string) => {
    let known = columns.get(table);
    if (!known) {
      known = client.$queryRaw<Column[]>`
        SELECT column_name::text AS name, data_type::text AS type, (is_nullable = 'NO' AND column_default IS NULL) AS needed
        FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table}`;
      columns.set(table, known);
    }
    return known;
  };
  const write = async (table: string, rows: Row[], skipDuplicates: boolean) => {
    const known = await columnsOf(table);
    const updatedAt = new Date().toISOString();
    // Rows with the same fields go together: a field that is left out keeps the default of the database.
    const groups = new Map<string, Row[]>();
    for (const given of rows) {
      const row: Row = {};
      for (const column of known) {
        const value = given[column.name];
        if (value !== undefined) row[column.name] = value;
        else if (column.needed && column.name === 'updatedAt') row.updatedAt = updatedAt;
        else if (column.needed && column.name === 'id' && column.type === 'uuid') row.id = randomUUID();
      }
      const unknown = Object.keys(given).find((name) => given[name] !== undefined && !(name in row));
      if (unknown) throw new Error(`${table} has no column ${unknown}`);
      const key = Object.keys(row).join();
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    let count = 0;
    for (const group of groups.values()) {
      const names = Object.keys(group[0]!).map((name) => `"${name}"`).join(', ');
      for (let i = 0; i < group.length; i += ROWS) {
        const json = JSON.stringify(group.slice(i, i + ROWS), (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
        count += await client.$executeRawUnsafe(
          `INSERT INTO "${table}" (${names}) SELECT ${names} FROM jsonb_populate_recordset(NULL::"${table}", $1::jsonb)${skipDuplicates ? ' ON CONFLICT DO NOTHING' : ''}`,
          json,
        );
      }
    }
    return { count };
  };
  return new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof property !== 'string' || /^[$_]/.test(property) || typeof value !== 'object' || value === null || !('createMany' in value))
        return typeof value === 'function' ? (value.bind(target) as unknown) : value;
      const table = property[0]!.toUpperCase() + property.slice(1);
      return new Proxy(value, {
        get: (delegate, name) => name === 'createMany'
          ? ({ data, skipDuplicates = false }: { data: Row | Row[]; skipDuplicates?: boolean }) => write(table, Array.isArray(data) ? data : [data], skipDuplicates)
          : (Reflect.get(delegate, name, delegate) as unknown),
      });
    },
  });
}
