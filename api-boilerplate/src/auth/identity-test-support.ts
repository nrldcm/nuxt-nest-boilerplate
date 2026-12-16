import type { DataSource } from 'typeorm';

export type Row = Record<string, any>;

const operatorValue = (v: unknown): unknown => (v && typeof v === 'object' && 'value' in (v as object) ? (v as { value: unknown }).value : v);

const copy = (row: Row | undefined): Row | undefined => (row ? { ...row } : undefined);

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    const actual = row[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const type = (v as { type?: string }).type;
      const value = operatorValue(v);
      if (type === 'lessThan') return actual < (value as Date);
      if (type === 'in') return (value as unknown[]).includes(actual);
      return true;
    }
    return actual === v;
  });
}

export class FakeQb {
  values: Row = {};
  params: Row = {};
  sql: string[] = [];

  constructor(
    private table: FakeTable,
    private readonly resolve?: (entity: unknown) => FakeTable,
  ) {}

  update = (entity?: unknown) => {
    if (entity && this.resolve) this.table = this.resolve(entity);
    return this;
  };
  select = () => this;
  addSelect = () => this;
  innerJoin = () => this;
  updateEntity = () => this;
  callListeners = () => this;
  set = (values: Row) => ((this.values = values), this);
  where = (sql: string, params?: Row) => (this.sql.push(sql), Object.assign(this.params, params ?? {}), this);
  andWhere = this.where;
  orderBy = () => this;
  execute = async () => ({ affected: this.table.onUpdate ? this.table.onUpdate(this.values, this.params, this.sql.join(' ')) : 0 });
  getMany = async () => this.table.onSelect?.(this.params) ?? [];
  getOneOrFail = async () => this.table.rows.find((r) => r.id === this.params.id)!;
}

export class FakeTable {
  rows: Row[] = [];
  onUpdate?: (values: Row, params: Row, sql: string) => number;
  onSelect?: (params: Row) => Row[];
  insert = vi.fn(async (row: Row) => void this.rows.push({ ...row }));
  delete = vi.fn(async (where: Row) => void (this.rows = this.rows.filter((r) => !matches(r, where))));
  findOneBy = vi.fn(async (where: Row) => copy(this.rows.find((r) => matches(r, where))) ?? null);
  findOne = vi.fn(async ({ where }: { where: Row }) => copy(this.rows.find((r) => matches(r, where))) ?? null);
  findOneOrFail = vi.fn(async ({ where }: { where: Row }) => copy(this.rows.find((r) => matches(r, where)))!);
  existsBy = vi.fn(async (where: Row) => this.rows.some((r) => matches(r, where)));
  countBy = vi.fn(async (where: Row) => this.rows.filter((r) => matches(r, where)).length);
  find = vi.fn(async (options: { where?: Row } = {}) => this.rows.filter((r) => matches(r, options.where ?? {})));
  findAndCount = vi.fn(async (options: { where?: Row } = {}) => {
    const rows = this.rows.filter((r) => matches(r, options.where ?? {}));
    return [rows, rows.length] as const;
  });
  update = vi.fn(async (where: Row, values: Row) => {
    for (const row of this.rows.filter((r) => matches(r, where))) Object.assign(row, values);
  });
  createQueryBuilder = () => new FakeQb(this);
}

export interface FakeDb {
  dataSource: DataSource;
  table(entity: unknown): FakeTable;
  relationCalls: { userId: string; add: string[]; remove: string[] }[];
}

/** An in-memory DataSource for service specs: repositories per entity class, transactions that run inline. */
export function fakeDb(...entities: unknown[]): FakeDb {
  const tables = new Map<unknown, FakeTable>(entities.map((e) => [e, new FakeTable()]));
  const relationCalls: FakeDb['relationCalls'] = [];
  const get = (entity: unknown) => {
    let table = tables.get(entity);
    if (!table) tables.set(entity, (table = new FakeTable()));
    return table;
  };
  const manager = {
    getRepository: get,
    createQueryBuilder: () =>
      Object.assign(new FakeQb(new FakeTable(), get), {
        relation: () => ({
          of: (userId: string) => ({
            addAndRemove: async (add: string[], remove: string[]) => void relationCalls.push({ userId, add, remove }),
            add: async (id: string) => void relationCalls.push({ userId, add: [id], remove: [] }),
          }),
        }),
      }),
  };
  const dataSource = {
    ...manager,
    transaction: async (callback: (m: typeof manager) => Promise<unknown>) => callback(manager),
  } as unknown as DataSource;
  return { dataSource, table: get, relationCalls };
}
