import { getMetadataArgsStorage, type ValueTransformer } from 'typeorm';
import { BooleanColumn, DateColumn, DB_TYPE, IdColumn, JsonColumn, newId, StringColumn } from './columns.js';

class ColumnsProbe {
  @IdColumn()
  id: string;

  @BooleanColumn()
  flag: boolean;

  @JsonColumn({ nullable: true })
  data: unknown;

  @StringColumn(40)
  name: string;

  @DateColumn()
  at: Date;
}

function column(name: string) {
  const args = getMetadataArgsStorage().columns.find((c) => c.target === ColumnsProbe && c.propertyName === name);
  if (!args) throw new Error(`no column ${name}`);
  return args.options;
}

const transformer = (name: string) => column(name).transformer as ValueTransformer;

describe('column decorators', () => {
  it('reads the dialect from DB_TYPE', () => {
    expect(DB_TYPE).toBe(process.env.DB_TYPE ?? 'postgres');
  });

  it('stores ids as varchar(36)', () => {
    expect(column('id')).toMatchObject({ type: 'varchar', length: 36 });
  });

  it('uses dialect-specific string, boolean and date types', () => {
    const types = {
      postgres: { string: 'varchar', boolean: 'boolean', date: 'timestamptz', json: 'text' },
      mysql: { string: 'varchar', boolean: 'boolean', date: 'datetime', json: 'text' },
      mssql: { string: 'nvarchar', boolean: 'bit', date: 'datetime2', json: 'nvarchar' },
    }[DB_TYPE];
    expect(column('name')).toMatchObject({ type: types.string, length: 40 });
    expect(column('flag').type).toBe(types.boolean);
    expect(column('at')).toMatchObject({ type: types.date, precision: 3 });
    expect(column('data').type).toBe(types.json);
  });

  it('keeps caller options', () => {
    expect(column('data').nullable).toBe(true);
  });
});

describe('boolean transformer', () => {
  it.each([
    [1, true],
    [0, false],
    [true, true],
    [false, false],
    ['1', true],
  ])('reads %j as %j', (raw, expected) => {
    expect(transformer('flag').from(raw)).toBe(expected);
  });

  it('keeps null and undefined', () => {
    expect(transformer('flag').from(null)).toBeNull();
    expect(transformer('flag').from(undefined)).toBeUndefined();
  });

  it('writes values unchanged', () => {
    expect(transformer('flag').to(true)).toBe(true);
  });
});

describe('json transformer', () => {
  const json = () => transformer('data');

  it('round-trips objects and arrays', () => {
    const value = { all: [{ attr: 'resource.id', op: 'eq', value: { ref: 'subject.id' } }], ñ: 'ü' };
    expect(json().from(json().to(value))).toEqual(value);
    expect(json().from(json().to(['a', 'b']))).toEqual(['a', 'b']);
  });

  it('writes null as SQL NULL and leaves undefined out', () => {
    expect(json().to(null)).toBeNull();
    expect(json().to(undefined)).toBeUndefined();
  });

  it('reads NULL as null', () => {
    expect(json().from(null)).toBeNull();
    expect(json().from(undefined)).toBeNull();
  });

  it('passes through values a driver already parsed', () => {
    expect(json().from({ a: 1 })).toEqual({ a: 1 });
  });

  it('serializes strings as JSON strings', () => {
    expect(json().to('x')).toBe('"x"');
    expect(json().from('"x"')).toBe('x');
  });
});

describe('newId', () => {
  it('returns unique v4 UUIDs', () => {
    const ids = new Set(Array.from({ length: 1000 }, newId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
