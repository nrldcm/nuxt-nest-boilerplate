import { QueryFailedError } from 'typeorm';
import { isForeignKeyViolation, isUniqueViolation } from './errors.js';

const failed = (driverError: Record<string, unknown>) =>
  new QueryFailedError('SQL', [], Object.assign(new Error('driver'), driverError));

describe('isUniqueViolation', () => {
  it.each([
    ['postgres 23505', { code: '23505' }],
    ['mysql errno 1062', { errno: 1062 }],
    ['mysql ER_DUP_ENTRY', { code: 'ER_DUP_ENTRY' }],
    ['mssql number 2627', { number: 2627 }],
    ['mssql number 2601', { number: 2601 }],
    ['mssql nested 2627', { originalError: { info: { number: 2627 } } }],
  ])('detects %s', (_, driverError) => {
    expect(isUniqueViolation(failed(driverError))).toBe(true);
  });

  it.each([
    ['postgres FK', { code: '23503' }],
    ['mysql FK', { errno: 1452 }],
    ['mssql FK', { number: 547 }],
    ['other', { code: '42601' }],
  ])('ignores %s', (_, driverError) => {
    expect(isUniqueViolation(failed(driverError))).toBe(false);
  });

  it('ignores errors that are not query failures', () => {
    expect(isUniqueViolation(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });
});

describe('isForeignKeyViolation', () => {
  it.each([
    ['postgres 23503', { code: '23503' }],
    ['mysql 1451', { errno: 1451 }],
    ['mysql 1452', { errno: 1452 }],
    ['mssql 547', { number: 547 }],
    ['mssql nested 547', { originalError: { info: { number: 547 } } }],
  ])('detects %s', (_, driverError) => {
    expect(isForeignKeyViolation(failed(driverError))).toBe(true);
  });

  it.each([
    ['unique', { code: '23505' }],
    ['mssql unique', { number: 2627 }],
  ])('ignores %s', (_, driverError) => {
    expect(isForeignKeyViolation(failed(driverError))).toBe(false);
  });

  it('ignores errors that are not query failures', () => {
    expect(isForeignKeyViolation(Object.assign(new Error('x'), { errno: 1451 }))).toBe(false);
  });
});
