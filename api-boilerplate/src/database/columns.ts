import { randomUUID } from 'node:crypto';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  MssqlParameter,
  PrimaryColumn,
  UpdateDateColumn,
  VersionColumn,
  type ColumnOptions,
  type ValueTransformer,
} from 'typeorm';
import { DATABASE_TYPES, type DatabaseType } from '../config/env.js';

/**
 * Column types that behave identically on PostgreSQL, MySQL and SQL Server. The
 * dialect is read once, at import, from DB_TYPE: it decides the column types the
 * entities declare and therefore which migration set applies.
 */
export const DB_TYPE: DatabaseType = (() => {
  const value = (process.env.DB_TYPE ?? 'postgres') as DatabaseType;
  if (!DATABASE_TYPES.includes(value)) throw new Error(`Unsupported DB_TYPE "${value}"`);
  return value;
})();

const DATE_TYPE = { postgres: 'timestamptz', mysql: 'datetime', mssql: 'datetime2' } as const;
const STRING_TYPE = { postgres: 'varchar', mysql: 'varchar', mssql: 'nvarchar' } as const;
const BOOLEAN_TYPE = { postgres: 'boolean', mysql: 'boolean', mssql: 'bit' } as const;

const booleanTransformer: ValueTransformer = {
  to: (value: unknown) => value,
  from: (value: unknown) => (value === null || value === undefined ? value : Boolean(value)),
};

const jsonTransformer: ValueTransformer = {
  to: (value: unknown) => (value === undefined ? undefined : value === null ? null : JSON.stringify(value)),
  from: (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : (value ?? null)),
};

const dateOptions = (): Pick<ColumnOptions, 'type' | 'precision'> => ({ type: DATE_TYPE[DB_TYPE], precision: 3 });

/**
 * A date to compare with `=` in a query builder. Without a type SQL Server receives a `datetime`, rounded to about
 * 3 ms, which then rarely equals the stored `datetime2(3)`. The other databases take the date as it is.
 */
export const exactDate = (value: Date): Date | MssqlParameter => (DB_TYPE === 'mssql' ? new MssqlParameter(value, 'datetime2', 3) : value);

export const newId = (): string => randomUUID();

export const IdColumn = () => PrimaryColumn({ type: 'varchar', length: 36 });

export const UuidColumn = (options: ColumnOptions = {}) => Column({ type: 'varchar', length: 36, ...options });

export const StringColumn = (length: number, options: ColumnOptions = {}) =>
  Column({ type: STRING_TYPE[DB_TYPE], length, ...options });

export const BooleanColumn = (options: ColumnOptions = {}) =>
  Column({ type: BOOLEAN_TYPE[DB_TYPE], transformer: booleanTransformer, ...options });

export const IntColumn = (options: ColumnOptions = {}) => Column({ type: 'int', ...options });

export const DateColumn = (options: ColumnOptions = {}) => Column({ ...dateOptions(), ...options });

export const JsonColumn = (options: ColumnOptions = {}) =>
  Column({
    type: DB_TYPE === 'mssql' ? 'nvarchar' : 'text',
    ...(DB_TYPE === 'mssql' ? { length: 'MAX' } : {}),
    transformer: jsonTransformer,
    ...options,
  });

// TypeORM defaults MySQL timestamps to CURRENT_TIMESTAMP(6), which MySQL rejects on a datetime(3) column.
const mysqlNow = () => 'CURRENT_TIMESTAMP(3)';
export const CreatedAtColumn = () =>
  CreateDateColumn({ ...dateOptions(), name: 'created_at', ...(DB_TYPE === 'mysql' ? { default: mysqlNow } : {}) });
export const UpdatedAtColumn = () =>
  UpdateDateColumn({
    ...dateOptions(),
    name: 'updated_at',
    ...(DB_TYPE === 'mysql' ? { default: mysqlNow, onUpdate: 'CURRENT_TIMESTAMP(3)' } : {}),
  });
export const DeletedAtColumn = () => DeleteDateColumn({ ...dateOptions(), name: 'deleted_at' });
export const RowVersionColumn = () => VersionColumn({ name: 'row_version' });

/** Long text that is not JSON (`text` on PostgreSQL and MySQL, `nvarchar(max)` on SQL Server). */
export const TextColumn = (options: ColumnOptions = {}) =>
  Column({ type: DB_TYPE === 'mssql' ? 'nvarchar' : 'text', ...(DB_TYPE === 'mssql' ? { length: 'MAX' } : {}), ...options });

/** A whole number that can pass 2 billion (a passkey's use counter is unsigned 32-bit); read back as a JavaScript number. */
export const BigIntColumn = (options: ColumnOptions = {}) =>
  Column({ type: 'bigint', transformer: { to: (value: unknown) => value, from: (value: unknown) => (value === null || value === undefined ? value : Number(value)) }, ...options });
