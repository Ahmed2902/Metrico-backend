import { createHash, randomUUID } from 'node:crypto';

import { AppError } from '../../errors/app-error.js';
import { nameKey } from './expense-hints.js';
import type { GroupCreateInput, LabelPatchInput } from './expense.schema.js';
import { ExpenseRepository, MAX_DEPARTMENTS, MAX_GROUPS, type DepartmentRow, type GroupRow } from './expense.repository.js';

const STARTERS = [
  { key: 'SALARIES', name: 'Salaries', category: 'OPERATIONS' },
  { key: 'RENT', name: 'Rent', category: 'OPERATIONS' },
  { key: 'SOFTWARE', name: 'Software', category: 'OPERATIONS' },
  { key: 'UTILITIES', name: 'Utilities', category: 'OPERATIONS' },
  { key: 'AGENCY', name: 'Agency', category: 'MARKETING' },
  { key: 'OTHER', name: 'Other', category: 'OTHER' },
] as const;

/** The id a starter group has in a store, before and after it has a row. */
export function starterGroupId(storeId: string, key: string): string {
  const hex = createHash('sha256').update(`expense-group:${storeId}:${key}`).digest('hex');
  // The layout of a version 8 UUID: a value of our own making.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The stored groups and, for each starter without a row yet, the starter itself. */
export function withStarters(storeId: string, rows: readonly GroupRow[]): GroupRow[] {
  const known = new Set(rows.map((r) => r.starterKey));
  return [...STARTERS.filter((s) => !known.has(s.key)).map((s) => ({ id: starterGroupId(storeId, s.key), name: s.name, nameKey: nameKey(s.name), category: s.category, starterKey: s.key, archivedAt: null })), ...rows];
}

type Label = Pick<GroupRow, 'id' | 'name' | 'nameKey' | 'archivedAt'>;
const WHAT = { group: { max: MAX_GROUPS, code: 'EXPENSE_GROUP', word: 'group' }, department: { max: MAX_DEPARTMENTS, code: 'EXPENSE_DEPARTMENT', word: 'department' } } as const;

/** Groups and departments: renamed and archived, never deleted (AHM-324). */
export class ExpenseGroupsService {
  constructor(
    private readonly repository: Pick<ExpenseRepository, 'groups' | 'departments' | 'inUse' | 'saveGroup' | 'saveDepartment'> = new ExpenseRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Every group of the store, the starters without a row included. */
  async all(storeId: string): Promise<{ groups: Map<string, GroupRow>; departments: Map<string, DepartmentRow> }> {
    const [groups, departments] = await Promise.all([this.repository.groups(storeId), this.repository.departments(storeId)]);
    return { groups: new Map(withStarters(storeId, groups).map((g) => [g.id, g])), departments: new Map(departments.map((d) => [d.id, d])) };
  }

  async groups(storeId: string) {
    const [{ groups }, used] = await Promise.all([this.all(storeId), this.repository.inUse(storeId)]);
    return { groups: [...groups.values()].map((g) => this.group(g, used.groups)) };
  }

  async departments(storeId: string) {
    const [{ departments }, used] = await Promise.all([this.all(storeId), this.repository.inUse(storeId)]);
    return { departments: [...departments.values()].map((d) => this.department(d, used.departments)) };
  }

  async createGroup(storeId: string, input: GroupCreateInput) {
    const id = randomUUID();
    const row = await this.repository.saveGroup(storeId, (rows) => ({ ...this.added(withStarters(storeId, rows), id, input.name, 'group'), category: input.category, starterKey: null }));
    return this.group(row, new Set());
  }

  async createDepartment(storeId: string, name: string) {
    const id = randomUUID();
    return this.department(await this.repository.saveDepartment(storeId, (rows) => this.added(rows, id, name, 'department')), new Set());
  }

  /** The category cannot be changed: that would rewrite past months. */
  async changeGroup(storeId: string, id: string, input: LabelPatchInput) {
    const row = await this.repository.saveGroup(storeId, (rows) => this.changed(withStarters(storeId, rows), id, input, 'group'));
    return this.group(row, (await this.repository.inUse(storeId)).groups);
  }

  async changeDepartment(storeId: string, id: string, input: LabelPatchInput) {
    const row = await this.repository.saveDepartment(storeId, (rows) => this.changed(rows, id, input, 'department'));
    return this.department(row, (await this.repository.inUse(storeId)).departments);
  }

  private added(rows: readonly Label[], id: string, name: string, kind: keyof typeof WHAT): Label {
    const { max, code, word } = WHAT[kind];
    this.refuseSameName(rows, id, name, kind);
    if (rows.filter((r) => r.archivedAt === null).length >= max) throw new AppError(`There can be at most ${max} ${word}s. Archive one you no longer use`, 409, `${code}_LIMIT`);
    return { id, name, nameKey: nameKey(name), archivedAt: null };
  }

  private changed<T extends Label>(rows: readonly T[], id: string, input: LabelPatchInput, kind: keyof typeof WHAT): T {
    const { code, word } = WHAT[kind];
    const row = rows.find((r) => r.id === id);
    if (!row) throw new AppError(`That ${word} was not found`, 404, `${code}_NOT_FOUND`);
    if (input.name !== undefined) this.refuseSameName(rows, id, input.name, kind);
    return {
      ...row,
      ...(input.name === undefined ? {} : { name: input.name, nameKey: nameKey(input.name) }),
      ...(input.archived === undefined ? {} : { archivedAt: input.archived ? (row.archivedAt ?? this.now()) : null }),
    };
  }

  private refuseSameName(rows: readonly Label[], id: string, name: string, kind: keyof typeof WHAT) {
    if (rows.some((r) => r.id !== id && r.nameKey === nameKey(name))) throw new AppError(`There is already a ${WHAT[kind].word} with that name`, 409, `${WHAT[kind].code}_EXISTS`);
  }

  private group = (g: GroupRow, used: ReadonlySet<string>) => ({ id: g.id, name: g.name, starterKey: g.starterKey, category: g.category, archived: g.archivedAt !== null, inUse: used.has(g.id) });
  private department = (d: DepartmentRow, used: ReadonlySet<string>) => ({ id: d.id, name: d.name, archived: d.archivedAt !== null, inUse: used.has(d.id) });
}

export const expenseGroupsService = new ExpenseGroupsService();
