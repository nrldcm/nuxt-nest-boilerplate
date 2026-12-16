import { QueryFailedError } from 'typeorm';

interface DriverError {
  code?: string;
  errno?: number;
  number?: number;
  originalError?: { info?: { number?: number } };
}

function driverError(error: unknown): DriverError | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  return (error as QueryFailedError & { driverError?: DriverError }).driverError;
}

export function isUniqueViolation(error: unknown): boolean {
  const e = driverError(error);
  if (!e) return false;
  const mssqlNumber = e.number ?? e.originalError?.info?.number;
  return e.code === '23505' || e.errno === 1062 || e.code === 'ER_DUP_ENTRY' || mssqlNumber === 2627 || mssqlNumber === 2601;
}

export function isForeignKeyViolation(error: unknown): boolean {
  const e = driverError(error);
  if (!e) return false;
  const mssqlNumber = e.number ?? e.originalError?.info?.number;
  return e.code === '23503' || e.errno === 1451 || e.errno === 1452 || mssqlNumber === 547;
}
