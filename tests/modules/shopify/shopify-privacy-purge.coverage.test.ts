import { describe, expect, it } from 'vitest';

// Imported as text through Vite, so a pull request that changes a model or the purge also reruns this test.
const modelFiles = import.meta.glob<string>('../../../prisma/models/*.prisma', { query: '?raw', import: 'default', eager: true });
const purgeFiles = import.meta.glob<string>('../../../src/modules/shopify/privacy/shopify-privacy-purge.repository.ts', { query: '?raw', import: 'default', eager: true });

interface Relation {
  child: string;
  parent: string;
  onDelete: string;
}

/** Every foreign key in the Prisma schema, with Prisma's defaults when `onDelete` is left out. */
function relationsOf(schema: string): Relation[] {
  const relations: Relation[] = [];
  for (const [, child, body] of schema.matchAll(/^model (\w+) \{(.*?)^\}/gms)) {
    for (const [, parent, optional, args] of body!.matchAll(/^\s+\w+\s+(\w+)(\?)?\s+@relation\((.*)\)/gm)) {
      if (!args!.includes('fields:')) continue;
      relations.push({ child: child!, parent: parent!, onDelete: /onDelete: (\w+)/.exec(args!)?.[1] ?? (optional ? 'SetNull' : 'Restrict') });
    }
  }
  return relations;
}

/** Restricting foreign keys that would stop the purge: the child is not deleted, or only after its parent. */
function purgeGaps(relations: Relation[], purge: string): string[] {
  const deletedAt = new Map<string, number>();
  for (const match of purge.matchAll(/\btx\.(\w+)\.delete(?:Many)?\(/g)) if (!deletedAt.has(match[1]!)) deletedAt.set(match[1]!, match.index);
  /** When the rows of a model are gone: at its own delete, or with a parent they cascade from. */
  const goneAt = (model: string, seen: string[] = []): number => {
    const own = deletedAt.get(model[0]!.toLowerCase() + model.slice(1)) ?? Infinity;
    const parents = relations.filter((r) => r.child === model && r.onDelete === 'Cascade' && r.parent !== model && !seen.includes(r.parent));
    return Math.min(own, ...parents.map((r) => goneAt(r.parent, [...seen, model])));
  };
  return relations
    .filter((r) => (r.onDelete === 'Restrict' || r.onDelete === 'NoAction') && r.child !== r.parent)
    .filter((r) => goneAt(r.parent) !== Infinity && goneAt(r.child) >= goneAt(r.parent))
    .map((r) => `${r.child} -> ${r.parent}`);
}

describe('Shop redact purge covers the whole schema', () => {
  const relations = relationsOf(Object.values(modelFiles).join('\n'));
  const purge = Object.values(purgeFiles).join('\n');

  it('deletes every table that restricts the store delete, before the rows it points at', () => {
    expect(relations.filter((r) => r.parent === 'Store').length).toBeGreaterThan(50);
    expect(purgeGaps(relations, purge)).toEqual([]);
  });

  it('notices a new table that restricts on Store, and a delete in the wrong order', () => {
    const restricts = { child: 'NewTable', parent: 'Store', onDelete: 'Restrict' };
    expect(purgeGaps([...relations, restricts], purge)).toEqual(['NewTable -> Store']);
    expect(purgeGaps([restricts], 'tx.store.delete(); tx.newTable.deleteMany();')).toEqual(['NewTable -> Store']);
    expect(purgeGaps([restricts], 'tx.newTable.deleteMany(); tx.store.delete();')).toEqual([]);
    expect(purgeGaps([restricts, { child: 'NewTable', parent: 'Order', onDelete: 'Cascade' }], 'tx.order.deleteMany(); tx.store.delete();')).toEqual([]);
  });
});
