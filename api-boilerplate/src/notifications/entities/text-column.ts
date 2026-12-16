import { Column, type ColumnOptions } from 'typeorm';
import { DB_TYPE } from '../../database/columns.js';

export const TextColumn = (options: ColumnOptions = {}) =>
  Column({ type: DB_TYPE === 'mssql' ? 'nvarchar' : 'text', ...(DB_TYPE === 'mssql' ? { length: 'MAX' } : {}), ...options });
