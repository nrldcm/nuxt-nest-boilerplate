import { Catch, HttpException, HttpStatus, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import type { ErrorResponse } from '../common/http/error-response.js';
import { currentRequest } from '../common/request-context.js';

export class RateLimitedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super({ message: 'Too many requests, try again later', errorCode: 'rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/** Adds Retry-After to a 429 raised by one of the account flows, in the standard error shape. */
@Catch(RateLimitedException)
export class RateLimitedFilter implements ExceptionFilter {
  catch(exception: RateLimitedException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const requestId = currentRequest()?.requestId;
    const body: ErrorResponse = {
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Too many requests, try again later',
      errorCode: 'rate_limited',
      ...(requestId ? { requestId } : {}),
      timestamp: new Date().toISOString(),
    };
    response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    if (!response.headersSent) response.status(429).json(body);
  }
}
