import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileLog } from './file-log.js';
import { FileLogger } from './file-logger.js';
import { createRedactor } from './log-redaction.js';
import { runWithRequestContext } from './request-context.js';

const NOON = Date.UTC(2030, 0, 10, 12, 0, 0);
const MAIN = 'api-2030-01-10.1.log';
const ERRORS = 'api-error-2030-01-10.1.log';
const HTTP = 'api-http-2030-01-10.1.log';

let root: string;
let dir: string;
let files: FileLog;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'file-log-'));
  dir = join(root, 'logs');
  files = new FileLog(
    { dir, app: 'api', timeZone: 'Asia/Manila', maxFileBytes: 1_000_000, retentionDays: 14, maxTotalBytes: 0, now: () => NOON, flushIntervalMs: 60_000, warn: () => undefined },
    createRedactor({ secrets: ['env-secret-value-1234'] }),
  );
});

afterEach(() => {
  files.writer.closeSync();
  rmSync(root, { recursive: true, force: true });
});

const lines = async (name: string): Promise<string[]> => {
  await files.writer.flush();
  return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean);
};
const entries = async (name: string): Promise<Record<string, unknown>[]> => (await lines(name)).map((text) => JSON.parse(text) as Record<string, unknown>);

describe('FileLog', () => {
  it('writes one JSON object per line with time, level, context, message and the request id', async () => {
    runWithRequestContext({ requestId: 'req-12345678', ip: '127.0.0.1', userAgent: null }, () => files.record('log', 'Users', ['Created a user']));
    files.record('log', 'Users', ['No request here']);
    const [first, second] = await entries(MAIN);
    expect(first).toEqual({ time: '2030-01-10T12:00:00.000Z', level: 'info', context: 'Users', requestId: 'req-12345678', message: 'Created a user' });
    expect(second).toEqual({ time: '2030-01-10T12:00:00.000Z', level: 'info', context: 'Users', message: 'No request here' });
  });

  it('keeps the stack of an error, and sends warnings and errors to their own file too', async () => {
    files.record('warn', 'Auth', ['Slow login']);
    files.record('error', 'Auth', ['Login failed'], 'Error: boom\n    at login (auth.ts:1:1)');
    files.record('log', 'Auth', ['Fine']);
    const main = await entries(MAIN);
    const errors = await entries(ERRORS);
    expect(main.map((entry) => entry.message)).toEqual(['Slow login', 'Login failed', 'Fine']);
    expect(errors.map((entry) => entry.level)).toEqual(['warn', 'error']);
    expect(errors[1]).toMatchObject({ stack: 'Error: boom\n    at login (auth.ts:1:1)' });
  });

  it('takes the message and stack from an Error object', async () => {
    const error = new Error('disk is full');
    files.record('error', 'Store', [error]);
    const [entry] = await entries(ERRORS);
    expect(entry).toMatchObject({ level: 'error', message: 'disk is full' });
    expect(String(entry!.stack)).toContain('disk is full');
  });

  it('writes request lines only to the request file, with the request id', async () => {
    files.http('warn', { event: 'http_request', requestId: 'req-87654321', method: 'GET', path: '/api/v1/users', statusCode: 404, durationMs: 7 });
    files.record('warn', 'HTTP', [{ event: 'http_request', statusCode: 404 }]);
    const [entry] = await entries(HTTP);
    expect(entry).toMatchObject({ level: 'warn', context: 'HTTP', requestId: 'req-87654321', message: 'GET /api/v1/users 404 7ms', statusCode: 404 });
    expect(await lines(HTTP)).toHaveLength(1);
    expect(readdirSync(dir).filter((name) => name === MAIN || name === ERRORS)).toEqual([]);
  });

  it('keeps structured values and merges the extra values of a log call', async () => {
    files.record('log', 'Jobs', ['Run finished'], undefined, { jobId: 7, ms: 12 });
    const [entry] = await entries(MAIN);
    expect(entry).toMatchObject({ message: 'Run finished', jobId: 7, ms: 12 });
  });

  it('cannot be forged by an extra value named like a fixed field', async () => {
    files.record('log', 'Jobs', ['real'], undefined, { level: 'fatal', time: 'x', message: 'fake' });
    const [entry] = await entries(MAIN);
    expect(entry).toMatchObject({ level: 'info', time: '2030-01-10T12:00:00.000Z', message: 'real' });
  });

  describe('log injection', () => {
    it('keeps a value with line breaks on one line, and the line parses back to the same text', async () => {
      const hostile = `ok\nFAKE {"level":"fatal","message":"hacked"}\r\nnext${String.fromCharCode(0x2028)}line${String.fromCharCode(0x2029)}more\u0085end\u0000nul`;
      files.record('log', 'Auth\nFake', [hostile], undefined, { user: hostile, nested: { list: [hostile] } });
      files.event('info', 'Bootstrap', hostile, { hostile });
      files.http('log', { path: hostile, userAgent: hostile, statusCode: 200 });
      await files.writer.flush();
      for (const name of [MAIN, HTTP]) {
        const text = readFileSync(join(dir, name), 'utf8');
        const rows = text.split('\n');
        // Exactly the lines we wrote, plus the empty piece after the last line break.
        expect(rows.length).toBe(name === MAIN ? 3 : 2);
        expect(text).not.toMatch(new RegExp("[\\r\\u2028\\u2029\\u0085]"));
        for (const row of rows.filter(Boolean)) {
          const parsed = JSON.parse(row) as Record<string, unknown>;
          expect(parsed.level).toBe('info');
        }
      }
      const [first] = await entries(MAIN);
      expect(first).toMatchObject({ message: hostile, context: 'Auth\nFake', user: hostile });
    });
  });

  describe('secrets', () => {
    it('never writes passwords, tokens, codes, cookies, headers or bodies', async () => {
      const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlc2lnbmF0dXJl';
      files.record('error', 'Auth', [`Login failed for token ${jwt} with Bearer abcdefghijklmnop, code is 123456 and env-secret-value-1234`], undefined, {
        password: 'hunter2-plain',
        refreshToken: 'refresh-plain',
        authorization: 'Bearer zzzzzzzzzzzz',
        cookie: 'sid=cookie-plain',
        body: { email: 'a@example.com', password: 'body-plain' },
        headers: { 'x-api-key': 'key-plain' },
        otp: '654321',
        nested: { clientSecret: 'client-plain', ok: 'fine' },
      });
      files.http('log', { method: 'POST', path: '/api/v1/auth/login', statusCode: 401, query: { page: '1' }, referer: 'https://app.example.com/reset?token=reset-plain-value' });
      await files.writer.flush();
      const everything = [MAIN, ERRORS, HTTP].map((name) => readFileSync(join(dir, name), 'utf8')).join('');
      for (const secret of ['hunter2-plain', 'refresh-plain', 'zzzzzzzzzzzz', 'cookie-plain', 'body-plain', 'a@example.com', 'key-plain', '654321', '123456', 'client-plain', 'eyJhbGci', 'abcdefghijklmnop', 'env-secret-value-1234', 'reset-plain-value']) {
        expect(everything, secret).not.toContain(secret);
      }
      expect(everything).toContain('fine');
      expect(everything).toContain('[REDACTED]');
    });
  });

  it('writes 10,000 entries without losing one', async () => {
    for (let index = 0; index < 10_000; index += 1) files.record('log', 'Load', [`entry ${index}`]);
    await files.writer.flush();
    const rows = await lines(MAIN);
    expect(rows).toHaveLength(10_000);
    expect(JSON.parse(rows[9_999]!)).toMatchObject({ message: 'entry 9999' });
  });

  it('shortens an entry that is too big for one line', async () => {
    files.record('log', 'Big', ['x'], undefined, Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`k${index}`, 'y'.repeat(3_500)])));
    const [entry] = await entries(MAIN);
    expect(entry).toMatchObject({ message: 'x', truncated: true });
  });
});

describe('FileLogger', () => {
  it('prints as the console logger does and also writes the lines, including the context given as the last argument', async () => {
    const logger = new FileLogger({ colors: false, logLevels: ['log', 'warn', 'error'] }, files);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let printed = 0;
    try {
      logger.log('Mapped {/api/health, GET} route', 'RouterExplorer');
      logger.warn('Careful');
      logger.error('Failed', 'Error: x\n    at a (b.ts:1:1)', 'Users');
      logger.debug('not enabled');
      printed = out.mock.calls.length + err.mock.calls.length;
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    const main = await entries(MAIN);
    expect(main.map((entry) => [entry.level, entry.context, entry.message])).toEqual([
      ['info', 'RouterExplorer', 'Mapped {/api/health, GET} route'],
      ['warn', undefined, 'Careful'],
      ['error', 'Users', 'Failed'],
    ]);
    expect(main[2]).toMatchObject({ stack: 'Error: x\n    at a (b.ts:1:1)' });
    expect(printed).toBeGreaterThanOrEqual(3);
  });

  it('works without log files', () => {
    const logger = new FileLogger({ colors: false }, undefined);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(() => logger.log('hello')).not.toThrow();
    } finally {
      out.mockRestore();
    }
  });
});
