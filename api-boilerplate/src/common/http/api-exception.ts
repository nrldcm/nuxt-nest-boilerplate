import { HttpException } from '@nestjs/common';

export interface ApiExceptionOptions {
  /** Extra fields merged into the error body (never secrets). */
  extra?: Record<string, unknown>;
  /** Response headers such as Retry-After. */
  headers?: Record<string, string>;
}

/** An error with a stable `errorCode`, optional body fields and headers, rendered by AllExceptionsFilter. */
export class ApiException extends HttpException {
  constructor(status: number, errorCode: string, message: string, options: ApiExceptionOptions = {}) {
    super({ message, errorCode, ...(options.extra ? { extra: options.extra } : {}), ...(options.headers ? { headers: options.headers } : {}) }, status);
  }
}
