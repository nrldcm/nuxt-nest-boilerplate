import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RotatingLogWriter, type RotatingLogOptions } from './rotating-log-writer.js';

// 2030-01-10 12:00 UTC is 20:00 in Manila (UTC+8): midnight there is 16:00 UTC.
const NOON = Date.UTC(2030, 0, 10, 12, 0, 0);
const MANILA_MIDNIGHT = Date.UTC(2030, 0, 10, 16, 0, 0);

let dir: string;
let clock: number;
let warnings: string[];
const open: RotatingLogWriter[] = [];

function create(overrides: Partial<RotatingLogOptions> = {}): RotatingLogWriter {
  const writer = new RotatingLogWriter({
    dir,
    app: 'api',
    channels: ['error', 'http'],
    timeZone: 'Asia/Manila',
    maxFileBytes: 1_000_000,
    retentionDays: 14,
    maxTotalBytes: 0,
    now: () => clock,
    flushIntervalMs: 60_000,
    retryDelayMs: 600_000,
    warn: (message) => warnings.push(message),
    ...overrides,
  });
  open.push(writer);
  return writer;
}

const names = () => readdirSync(dir).filter((name) => !name.startsWith('.')).sort();
const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const line = (text: string, size = 0) => (size > 0 ? text.padEnd(size - 1, '.') : text);

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'log-writer-')), 'logs');
  clock = NOON;
  warnings = [];
});

afterEach(() => {
  for (const writer of open.splice(0)) writer.closeSync();
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

describe('RotatingLogWriter', () => {
  it('writes each line to <app>-<day>.1.log, in order, readable by the owner only', async () => {
    const writer = create();
    writer.write('', 'one');
    writer.write('', 'two');
    expect(writer.pending()).toBe(2);
    await writer.flush();
    expect(writer.pending()).toBe(0);
    expect(names()).toEqual(['api-2030-01-10.1.log']);
    expect(read('api-2030-01-10.1.log')).toBe('one\ntwo\n');
    if (process.platform !== 'win32') expect(statSync(join(dir, 'api-2030-01-10.1.log')).mode & 0o077).toBe(0);
  });

  it('keeps each kind of line in its own file', async () => {
    const writer = create();
    writer.write('', 'main');
    writer.write('error', 'bad');
    writer.write('http', 'request');
    await writer.flush();
    expect(names()).toEqual(['api-2030-01-10.1.log', 'api-error-2030-01-10.1.log', 'api-http-2030-01-10.1.log']);
    expect(read('api-error-2030-01-10.1.log')).toBe('bad\n');
  });

  it('starts a new file at midnight in the configured time zone, not in UTC', async () => {
    const writer = create();
    clock = MANILA_MIDNIGHT - 1_000;
    writer.write('', 'before');
    await writer.flush();
    clock = MANILA_MIDNIGHT;
    writer.write('', 'after');
    await writer.flush();
    expect(names()).toEqual(['api-2030-01-10.1.log', 'api-2030-01-11.1.log']);
    expect(read('api-2030-01-10.1.log')).toBe('before\n');
    expect(read('api-2030-01-11.1.log')).toBe('after\n');
    expect(writer.dayOf(Date.UTC(2030, 0, 10, 15, 59, 59))).toBe('2030-01-10');
    expect(writer.dayOf(Date.UTC(2030, 0, 10, 16, 0, 0))).toBe('2030-01-11');
  });

  it('starts a new part when a file would grow past the limit and loses no line', async () => {
    const writer = create({ maxFileBytes: 100 });
    const sent = Array.from({ length: 10 }, (_, index) => line(`line-${index}`, 30));
    for (const text of sent) writer.write('', text);
    await writer.flush();
    const files = names();
    expect(files.length).toBeGreaterThan(2);
    expect(files[0]).toBe('api-2030-01-10.1.log');
    for (const file of files) expect(statSync(join(dir, file)).size).toBeLessThanOrEqual(100);
    const all = files.map(read).join('');
    expect(all.split('\n').filter(Boolean)).toEqual(sent);
  });

  it('puts a line longer than the limit alone in a file instead of looping', async () => {
    const writer = create({ maxFileBytes: 50 });
    writer.write('', 'short');
    writer.write('', 'x'.repeat(200));
    writer.write('', 'tail');
    await writer.flush();
    expect(names()).toHaveLength(3);
  });

  it('continues the last part of the day after a restart, and starts a new part when it is full', async () => {
    const first = create({ maxFileBytes: 100 });
    first.write('', line('a', 40));
    await first.flush();
    first.closeSync();
    const second = create({ maxFileBytes: 100 });
    second.write('', line('b', 40));
    await second.flush();
    expect(names()).toEqual(['api-2030-01-10.1.log']);
    expect(read('api-2030-01-10.1.log').split('\n').filter(Boolean)).toHaveLength(2);
    second.closeSync();
    const third = create({ maxFileBytes: 100 });
    third.write('', line('c', 40));
    await third.flush();
    expect(names()).toEqual(['api-2030-01-10.1.log', 'api-2030-01-10.2.log']);
  });

  it('does not touch files of another day when it restarts', async () => {
    const first = create();
    first.write('', 'old');
    await first.flush();
    first.closeSync();
    clock = NOON + 2 * 86_400_000;
    const second = create();
    second.write('', 'new');
    await second.flush();
    expect(names()).toEqual(['api-2030-01-10.1.log', 'api-2030-01-12.1.log']);
  });

  it('flushes by itself after the flush interval', async () => {
    const writer = create({ flushIntervalMs: 10 });
    writer.write('', 'later');
    expect(existsSync(join(dir, 'api-2030-01-10.1.log'))).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(read('api-2030-01-10.1.log')).toBe('later\n');
  });

  it('writes what is left without waiting when the process is about to end', () => {
    const writer = create();
    writer.write('', 'last words');
    writer.write('error', 'last error');
    writer.closeSync();
    expect(read('api-2030-01-10.1.log')).toBe('last words\n');
    expect(read('api-error-2030-01-10.1.log')).toBe('last error\n');
  });

  it('closes within the time limit', async () => {
    const writer = create();
    writer.write('', 'bye');
    await writer.close(1_000);
    expect(read('api-2030-01-10.1.log')).toBe('bye\n');
    writer.write('', 'ignored after close');
    expect(writer.pending()).toBe(0);
  });

  describe('retention', () => {
    const touch = (name: string, size = 10) => writeFileSync(join(dir, name), 'x'.repeat(size));

    it('deletes files older than the retention days, and only files with its own name pattern', async () => {
      mkdirSync(dir, { recursive: true });
      // clock is 2030-01-10 in Manila: with 14 days, the files of 2029-12-27 and later stay.
      const own = ['api-2029-12-26.1.log', 'api-2029-12-26.3.p4242.log', 'api-error-2029-12-01.2.log', 'api-http-2029-11-30.1.log'];
      const keep = ['api-2029-12-27.1.log', 'api-2030-01-09.1.log'];
      const foreign = [
        'api-notes-2020-01-01.1.log',
        'other-2020-01-01.1.log',
        'api-2020-01-01.1.log.bak',
        'api-2020-01-01.txt',
        'api-2020-01-01.log',
        'xapi-2020-01-01.1.log',
        'api-2020-01-01.1.log.gz',
        'readme.md',
        '.api.owner-old',
      ];
      for (const name of [...own, ...keep, ...foreign]) touch(name);
      mkdirSync(join(dir, 'api-2020-01-01.9.log'));
      const writer = create();
      await writer.sweep();
      expect(own.filter((name) => existsSync(join(dir, name)))).toEqual([]);
      expect(keep.filter((name) => !existsSync(join(dir, name)))).toEqual([]);
      expect(foreign.filter((name) => !existsSync(join(dir, name)))).toEqual([]);
      expect(existsSync(join(dir, 'api-2020-01-01.9.log'))).toBe(true);
    });

    it('sweeps when it opens a file and keeps everything when retention is 0', async () => {
      mkdirSync(dir, { recursive: true });
      touch('api-2020-01-01.1.log');
      const writer = create({ retentionDays: 0 });
      writer.write('', 'now');
      await writer.flush();
      await writer.sweep();
      expect(existsSync(join(dir, 'api-2020-01-01.1.log'))).toBe(true);
      const strict = create({ retentionDays: 1 });
      strict.write('error', 'now');
      await strict.flush();
      await strict.sweep();
      expect(existsSync(join(dir, 'api-2020-01-01.1.log'))).toBe(false);
    });

    it('deletes the oldest files first while the total is over the cap, never the open file or other files', async () => {
      mkdirSync(dir, { recursive: true });
      for (const [index, name] of ['api-2030-01-05.1.log', 'api-2030-01-06.1.log', 'api-2030-01-07.1.log', 'api-2030-01-08.1.log', 'api-2030-01-09.1.log'].entries()) {
        touch(name, 100);
        // Older than the "in use" window of the fake clock.
        const old = new Date(clock - (10 - index) * 3_600_000);
        utimesSync(join(dir, name), old, old);
      }
      touch('notes.txt', 5_000);
      const writer = create({ maxTotalBytes: 250 });
      writer.write('', 'x'.repeat(50));
      await writer.flush();
      await writer.sweep();
      expect(names().filter((name) => name.startsWith('api-'))).toEqual(['api-2030-01-09.1.log', 'api-2030-01-10.1.log']);
      expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
    });

    it('leaves the open file alone even when it alone is over the cap', async () => {
      const writer = create({ maxTotalBytes: 10 });
      writer.write('', 'x'.repeat(100));
      await writer.flush();
      await writer.sweep();
      expect(names()).toEqual(['api-2030-01-10.1.log']);
    });
  });

  describe('when the disk fails', () => {
    it('warns once, keeps running, keeps the lines and writes them when the folder works again', async () => {
      // The folder is a plain file, so no log file can be created in it.
      const blocked = join(dir, '..', 'blocked');
      writeFileSync(blocked, 'not a folder');
      const writer = create({ dir: blocked });
      writer.write('', 'first');
      await expect(writer.flush()).resolves.toBeUndefined();
      writer.write('', 'second');
      await writer.flush();
      await writer.flush();
      expect(warnings.filter((message) => message.includes('cannot write'))).toHaveLength(1);
      expect(writer.pending()).toBe(2);
      rmSync(blocked);
      await writer.flush();
      expect(writer.pending()).toBe(0);
      expect(warnings.some((message) => message.includes('works again'))).toBe(true);
      expect(readFileSync(join(blocked, 'api-2030-01-10.1.log'), 'utf8')).toBe('first\nsecond\n');
    });

    it('retries by itself after the retry delay', async () => {
      const blocked = join(dir, '..', 'blocked2');
      writeFileSync(blocked, 'not a folder');
      const writer = create({ dir: blocked, retryDelayMs: 20, flushIntervalMs: 5 });
      writer.write('', 'kept');
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(writer.pending()).toBe(1);
      rmSync(blocked);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(writer.pending()).toBe(0);
      expect(readFileSync(join(blocked, 'api-2030-01-10.1.log'), 'utf8')).toBe('kept\n');
    });

    it('drops the oldest lines when the buffer is full and says how many', async () => {
      const blocked = join(dir, '..', 'blocked3');
      writeFileSync(blocked, 'not a folder');
      const writer = create({ dir: blocked, maxBufferBytes: 100 });
      for (let index = 0; index < 20; index += 1) writer.write('', line(`n${index}`, 20));
      expect(writer.pending()).toBe(5);
      rmSync(blocked);
      await writer.flush();
      const lines = readFileSync(join(blocked, 'api-2030-01-10.1.log'), 'utf8').split('\n').filter(Boolean);
      const notice = JSON.parse(lines[0]!) as { message: string; dropped: number; level: string };
      expect(notice).toMatchObject({ level: 'warn', dropped: 15 });
      expect(notice.message).toContain('15 log lines were dropped');
      expect(lines.slice(1).map((text) => text.split('.')[0])).toEqual(['n15', 'n16', 'n17', 'n18', 'n19']);
      expect(warnings.some((message) => message.includes('15 log lines were dropped'))).toBe(true);
    });

    it('never throws into the caller', () => {
      const writer = create();
      expect(() => writer.write('missing channel', 'x')).not.toThrow();
      expect(() => writer.write('', undefined as unknown as string)).not.toThrow();
      writer.closeSync();
      expect(() => writer.write('', 'after close')).not.toThrow();
    });
  });

  describe('several processes on one machine', () => {
    it('gives a second live process its own files, with its process id in the name', async () => {
      const first = create({ processId: 111, isProcessAlive: () => true });
      const second = create({ processId: 222, isProcessAlive: () => true });
      first.write('', 'from first');
      second.write('', 'from second');
      await Promise.all([first.flush(), second.flush()]);
      const files = names();
      expect(files).toHaveLength(2);
      const shared = files.find((name) => name.includes('.p222.'))!;
      const plain = files.find((name) => !name.includes('.p'))!;
      expect(shared).toMatch(/^api-2030-01-10\.\d+\.p222\.log$/);
      expect(read(plain)).toBe('from first\n');
      expect(read(shared)).toBe('from second\n');
    });

    it('does not mix lines when both write a lot', async () => {
      const first = create({ processId: 111, isProcessAlive: () => true, maxFileBytes: 400 });
      const second = create({ processId: 222, isProcessAlive: () => true, maxFileBytes: 400 });
      for (let index = 0; index < 50; index += 1) {
        first.write('', `A${index}`.padEnd(30, '-'));
        second.write('', `B${index}`.padEnd(30, '-'));
      }
      await Promise.all([first.flush(), second.flush()]);
      for (const file of names()) {
        const lines = read(file).split('\n').filter(Boolean);
        expect(new Set(lines.map((text) => text[0])).size).toBe(1);
        for (const text of lines) expect(text).toMatch(/^[AB]\d+-+$/);
      }
    });

    it('takes over from a process that is gone, and releases the name when it closes', async () => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, '.api.owner'), '999');
      const writer = create({ processId: 111, isProcessAlive: () => false });
      writer.write('', 'mine');
      await writer.flush();
      expect(names()).toEqual(['api-2030-01-10.1.log']);
      expect(readFileSync(join(dir, '.api.owner'), 'utf8')).toBe('111');
      writer.closeSync();
      expect(existsSync(join(dir, '.api.owner'))).toBe(false);
    });

    it('a second process does not remove the owner file when it closes', () => {
      const first = create({ processId: 111, isProcessAlive: () => true });
      const second = create({ processId: 222, isProcessAlive: () => true });
      second.closeSync();
      expect(readFileSync(join(dir, '.api.owner'), 'utf8')).toBe('111');
      first.closeSync();
    });
  });

  it('falls back to UTC with one warning for a time zone it does not know', async () => {
    const writer = create({ timeZone: 'Mars/Olympus' });
    expect(warnings).toHaveLength(1);
    expect(writer.dayOf(Date.UTC(2030, 0, 10, 23, 0, 0))).toBe('2030-01-10');
  });
});
