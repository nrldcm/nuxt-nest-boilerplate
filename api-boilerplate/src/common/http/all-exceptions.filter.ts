import { Catch, HttpException, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { EntityNotFoundError, OptimisticLockVersionMismatchError } from 'typeorm';
import { isForeignKeyViolation, isUniqueViolation } from '../../database/errors.js';
import { currentRequest } from '../request-context.js';
import type { ErrorResponse } from './error-response.js';

interface Normalized {
  status: number;
  message: string | string[];
  errorCode?: string;
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
}

function reasonPhrase(status: number): string {
  const name = HttpStatus[status];
  return typeof name === 'string'
    ? name
        .toLowerCase()
        .split('_')
        .map((w) => w[0]!.toUpperCase() + w.slice(1))
        .join(' ')
    : 'Error';
}

function statusOf(error: unknown): number | undefined {
  const { status, statusCode } = (error ?? {}) as { status?: unknown; statusCode?: unknown };
  const value = status ?? statusCode;
  return typeof value === 'number' ? value : undefined;
}

/** http-errors (body-parser, Express) carry `expose`; Express reports bad JSON and bad URIs as SyntaxError and URIError. */
function isTransportError(error: unknown): error is Error {
  if (!(error instanceof Error) || error instanceof HttpException || statusOf(error) === undefined) return false;
  return typeof (error as { expose?: unknown }).expose === 'boolean' || error instanceof SyntaxError || error instanceof URIError;
}

function transportError(status: number, error: Error): Normalized {
  const type = (error as { type?: unknown }).type;
  if (status === 413) return { status, message: 'Request body too large' };
  if (type === 'entity.parse.failed' || error instanceof SyntaxError) return { status, message: 'Malformed JSON body' };
  if (error instanceof URIError) return { status, message: 'Malformed request URI' };
  return { status, message: reasonPhrase(status) };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const response = host.switchToHttp().getResponse<Response>();
    const { status, message, errorCode, extra, headers } = this.normalize(exception);

    if (status >= 500) {
      this.logger.error(
        `Unhandled error [${currentRequest()?.requestId ?? '-'}]`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const body: ErrorResponse = {
      ...(extra ?? {}),
      statusCode: status,
      error: reasonPhrase(status),
      message,
      ...(errorCode ? { errorCode } : {}),
      ...(currentRequest()?.requestId ? { requestId: currentRequest()!.requestId } : {}),
      timestamp: new Date().toISOString(),
    };
    for (const [name, value] of Object.entries(headers ?? {})) response.setHeader(name, value);
    if (!response.headersSent) response.status(status).json(body);
  }

  private normalize(exception: unknown): Normalized {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // Express and body-parser errors arrive wrapped by the adapter with their raw message
      // (parser internals, echoed input): answer them with fixed text instead.
      if (isTransportError(exception.cause)) return transportError(status, exception.cause);
      const payload = exception.getResponse();
      if (typeof payload === 'string') return { status, message: payload };
      const { message, errorCode, extra, headers } = payload as {
        message?: string | string[];
        errorCode?: string;
        extra?: Record<string, unknown>;
        headers?: Record<string, string>;
      };
      return {
        status,
        message: status >= 500 && !(status === 503 && errorCode) ? 'Internal server error' : (message ?? exception.message),
        ...(typeof errorCode === 'string' ? { errorCode } : {}),
        ...((status < 500 || (status === 503 && errorCode)) && extra && typeof extra === 'object' ? { extra } : {}),
        ...(headers && typeof headers === 'object' ? { headers } : {}),
      };
    }
    if (isUniqueViolation(exception)) return { status: 409, message: 'A record with the same unique value already exists' };
    if (isForeignKeyViolation(exception)) return { status: 409, message: 'The record is still referenced by other records' };
    if (exception instanceof OptimisticLockVersionMismatchError) {
      return { status: 409, message: 'The record was modified concurrently; reload it and try again' };
    }
    if (exception instanceof EntityNotFoundError) return { status: 404, message: 'Not found' };
    const status = statusOf(exception);
    if (exception instanceof Error && status !== undefined && status >= 400 && status < 500) {
      return transportError(status, exception);
    }
    return { status: 500, message: 'Internal server error' };
  }
}
