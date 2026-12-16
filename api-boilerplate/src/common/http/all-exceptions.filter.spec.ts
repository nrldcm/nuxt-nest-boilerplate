import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type ArgumentsHost,
} from '@nestjs/common';
import { EntityNotFoundError, OptimisticLockVersionMismatchError, QueryFailedError } from 'typeorm';
import { runWithRequestContext } from '../request-context.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';
import { errorResponseSchema } from './error-response.js';

function fakeResponse(headersSent = false) {
  const response = {
    headersSent,
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      response.statusCode = code;
      return response;
    },
    json(body: unknown) {
      response.body = body;
      return response;
    },
  };
  return response;
}

function fakeHost(response: ReturnType<typeof fakeResponse>, type = 'http'): ArgumentsHost {
  return {
    getType: () => type,
    switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({}), getNext: () => undefined }),
  } as unknown as ArgumentsHost;
}

function queryError(driverError: Record<string, unknown>) {
  return new QueryFailedError('INSERT ...', [], Object.assign(new Error('driver'), driverError));
}

function run(exception: unknown) {
  const response = fakeResponse();
  new AllExceptionsFilter().catch(exception, fakeHost(response));
  return response as { statusCode: number; body: Record<string, unknown> };
}

describe('AllExceptionsFilter', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the message of 4xx HttpExceptions', () => {
    const { statusCode, body } = run(new NotFoundException('User not found'));
    expect(statusCode).toBe(404);
    expect(body).toMatchObject({ statusCode: 404, error: 'Not Found', message: 'User not found' });
    expect(errorResponseSchema.safeParse(body).success).toBe(true);
  });

  it('keeps validation message arrays', () => {
    const { body } = run(new BadRequestException(['email: invalid', 'password: too short']));
    expect(body.message).toEqual(['email: invalid', 'password: too short']);
  });

  it('passes errorCode through', () => {
    const { body } = run(new ForbiddenException({ message: 'nope', errorCode: 'access_denied' }));
    expect(body).toMatchObject({ statusCode: 403, message: 'nope', errorCode: 'access_denied' });
  });

  it('handles string payloads', () => {
    const { statusCode, body } = run(new HttpException('Slow down', 429));
    expect(statusCode).toBe(429);
    expect(body).toMatchObject({ error: 'Too Many Requests', message: 'Slow down' });
  });

  it.each([new InternalServerErrorException('db password is hunter2'), new ServiceUnavailableException({ message: 'internal host 10.0.0.5' })])(
    'hides 5xx HttpException details (%#)',
    (exception) => {
      const { body } = run(exception);
      expect(body.message).toBe('Internal server error');
    },
  );

  it('hides unknown errors and logs them', () => {
    const { statusCode, body } = run(new Error('secret stack detail'));
    expect(statusCode).toBe(500);
    expect(body).toMatchObject({ statusCode: 500, error: 'Internal Server Error', message: 'Internal server error' });
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('does not log 4xx errors', () => {
    run(new NotFoundException());
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it.each([
    ['postgres', { code: '23505' }],
    ['mysql errno', { errno: 1062 }],
    ['mysql code', { code: 'ER_DUP_ENTRY' }],
    ['mssql 2627', { number: 2627 }],
    ['mssql 2601', { originalError: { info: { number: 2601 } } }],
  ])('maps %s unique violations to 409', (_, driverError) => {
    const { statusCode, body } = run(queryError(driverError));
    expect(statusCode).toBe(409);
    expect(body.message).toBe('A record with the same unique value already exists');
  });

  it.each([
    ['postgres', { code: '23503' }],
    ['mysql 1451', { errno: 1451 }],
    ['mysql 1452', { errno: 1452 }],
    ['mssql', { number: 547 }],
  ])('maps %s foreign key violations to 409', (_, driverError) => {
    const { statusCode, body } = run(queryError(driverError));
    expect(statusCode).toBe(409);
    expect(body.message).toBe('The record is still referenced by other records');
  });

  it('hides other query failures', () => {
    const { statusCode, body } = run(queryError({ code: '42P01' }));
    expect(statusCode).toBe(500);
    expect(body.message).toBe('Internal server error');
  });

  it('maps optimistic lock failures to 409', () => {
    const { statusCode } = run(new OptimisticLockVersionMismatchError('UserEntity', 1, 2));
    expect(statusCode).toBe(409);
  });

  it('maps EntityNotFoundError to 404', () => {
    const { statusCode, body } = run(new EntityNotFoundError('UserEntity', { id: 'x' }));
    expect(statusCode).toBe(404);
    expect(body.message).toBe('Not found');
  });

  it('maps body-parser size errors to 413', () => {
    const error = Object.assign(new Error('request entity too large: limit 100kb'), { status: 413, type: 'entity.too.large' });
    const { statusCode, body } = run(error);
    expect(statusCode).toBe(413);
    expect(body).toMatchObject({ error: 'Payload Too Large', message: 'Request body too large' });
  });

  it('maps malformed JSON to 400 without echoing the parser message', () => {
    const error = Object.assign(new SyntaxError('Unexpected token } in JSON at position 12: {"a":}'), {
      status: 400,
      statusCode: 400,
      type: 'entity.parse.failed',
    });
    const { statusCode, body } = run(error);
    expect(statusCode).toBe(400);
    expect(body.message).toBe('Malformed JSON body');
  });

  it('uses the reason phrase for other status-bearing 4xx errors', () => {
    const { statusCode, body } = run(Object.assign(new Error('raw detail'), { statusCode: 415 }));
    expect(statusCode).toBe(415);
    expect(body.message).toBe('Unsupported Media Type');
  });

  it('ignores status-bearing errors outside 4xx', () => {
    expect(run(Object.assign(new Error('x'), { status: 502 })).statusCode).toBe(500);
  });

  it('includes the request id and a timestamp', () => {
    const response = fakeResponse();
    runWithRequestContext({ requestId: 'req-12345678', ip: '127.0.0.1', userAgent: null }, () =>
      new AllExceptionsFilter().catch(new NotFoundException(), fakeHost(response)),
    );
    const body = response.body as Record<string, unknown>;
    expect(body.requestId).toBe('req-12345678');
    expect(Date.parse(body.timestamp as string)).not.toBeNaN();
  });

  it('omits requestId outside a request', () => {
    expect(run(new NotFoundException()).body).not.toHaveProperty('requestId');
  });

  it('does not write when headers were already sent', () => {
    const response = fakeResponse(true);
    new AllExceptionsFilter().catch(new NotFoundException(), fakeHost(response));
    expect(response.statusCode).toBe(0);
    expect(response.body).toBeUndefined();
  });

  it('rethrows for non-HTTP contexts', () => {
    const error = new Error('rpc');
    expect(() => new AllExceptionsFilter().catch(error, fakeHost(fakeResponse(), 'rpc'))).toThrow(error);
  });
});
