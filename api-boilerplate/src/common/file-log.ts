import { resolve } from 'node:path';
import type { Env } from '../config/env.js';
import { createRedactor, type Redactor } from './log-redaction.js';
import { currentRequest } from './request-context.js';
import { RotatingLogWriter, type RotatingLogOptions } from './rotating-log-writer.js';

const MAX_LINE = 64 * 1024;
/** The API project folder: `src/common` and `dist/common` are both two levels below it. */
const PROJECT_ROOT = resolve(import.meta.dirname, '..', '..');

type Fields = Record<string, unknown>;

/** The fields every entry has, in this order, so the lines are easy to read in a plain text editor. */
const FIXED = new Set(['time', 'level', 'context', 'requestId', 'message', 'stack']);

/** Line separator, paragraph separator and next line: JSON leaves them as they are. Built from text so the file has no invisible characters. */
const LINE_ENDS = new RegExp('[\\u2028\\u2029\\u0085]', 'g');

/** JSON puts a line break in a string as `\n`; these three would still be seen as a line end by some tools. */
function oneLine(json: string): string {
  return json.replace(LINE_ENDS, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function plain(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Error) && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Turns log calls into redacted JSON lines for the rotating files:
 * `<app>-DATE.N.log` (everything except request lines), `<app>-error-DATE.N.log` (warnings and errors) and
 * `<app>-http-DATE.N.log` (one line per request). Nothing here throws.
 */
export class FileLog {
  readonly writer: RotatingLogWriter;
  private readonly now: () => number;

  constructor(options: RotatingLogOptions, private readonly redactor: Redactor = createRedactor()) {
    this.now = options.now ?? Date.now;
    this.writer = new RotatingLogWriter({ ...options, channels: ['error', 'http'] });
  }

  /** One call of the Nest logger: its message parts, stack and extra values. */
  record(level: string, context: string | undefined, messages: readonly unknown[], stack?: unknown, params?: Fields): void {
    try {
      const extras: Fields = { ...params };
      const parts: string[] = [];
      let errorStack = typeof stack === 'string' ? stack : undefined;
      for (const message of messages) {
        if (typeof message === 'string') parts.push(message);
        else if (message instanceof Error) {
          parts.push(message.message);
          errorStack ??= message.stack;
        } else if (plain(message)) Object.assign(extras, message);
        else if (message !== undefined) parts.push(String(this.redactor.value(message)));
      }
      const text = parts.join(' ') || (typeof extras.event === 'string' ? extras.event : '');
      // Request lines are written by `http()`, with their own file.
      if (extras.event === 'http_request') return;
      this.add(level, context, text, errorStack, extras, level === 'warn' || level === 'error' || level === 'fatal' ? ['', 'error'] : ['']);
    } catch {
      // A logger must never break the application.
    }
  }

  /** A line written by the application itself, such as the start and stop of the process. */
  event(level: 'info' | 'warn' | 'error' | 'fatal', context: string, message: string, extras: Fields = {}, stack?: string): void {
    try {
      this.add(level, context, message, stack, extras, level === 'info' ? [''] : ['', 'error']);
    } catch {
      // see record
    }
  }

  /** One finished HTTP request. Goes only to the request file, so it does not bury the rest. */
  http(level: string, fields: Fields): void {
    try {
      const summary = [fields.method, fields.path, fields.statusCode, typeof fields.durationMs === 'number' ? `${fields.durationMs}ms` : undefined].filter((part) => part !== undefined).join(' ');
      this.add(level, 'HTTP', summary, undefined, { event: 'http_request', ...fields }, ['http']);
    } catch {
      // see record
    }
  }

  flush(timeoutMs = 2_000): Promise<void> {
    return Promise.race([this.writer.flush(), new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, timeoutMs).unref())]);
  }

  close(timeoutMs = 2_000): Promise<void> {
    return this.writer.close(timeoutMs);
  }

  private add(level: string, context: string | undefined, message: string, stack: string | undefined, extras: Fields, channels: string[]): void {
    const requestId = extras.requestId ?? currentRequest()?.requestId;
    const entry: Fields = {
      time: new Date(this.now()).toISOString(),
      level: level === 'log' ? 'info' : level,
      ...(context ? { context } : {}),
      ...(typeof requestId === 'string' ? { requestId } : {}),
      message: this.redactor.text(message),
      ...(stack ? { stack: this.redactor.text(stack, 8_000) } : {}),
    };
    const clean = this.redactor.value(extras) as Fields;
    for (const [key, value] of Object.entries(clean)) {
      if (!FIXED.has(key) && value !== undefined) entry[key] = value;
    }
    let line = oneLine(JSON.stringify(entry));
    if (line.length > MAX_LINE) {
      const { time, level: lvl, context: ctx, requestId: id, message: msg } = entry;
      line = oneLine(JSON.stringify({ time, level: lvl, context: ctx, requestId: id, message: msg, truncated: true }));
    }
    for (const channel of channels) this.writer.write(channel, line);
  }
}

let active: FileLog | undefined;
let hooked = false;

export function getFileLog(): FileLog | undefined {
  return active;
}

export function fileLogOptions(config: Pick<Env, 'LOG_DIR' | 'LOG_FILE_MAX_MB' | 'LOG_FILE_RETENTION_DAYS' | 'LOG_FILE_MAX_TOTAL_MB' | 'SCHEDULE_DEFAULT_TIMEZONE'>, app = 'api'): RotatingLogOptions {
  return {
    dir: resolve(PROJECT_ROOT, config.LOG_DIR),
    app,
    timeZone: config.SCHEDULE_DEFAULT_TIMEZONE,
    maxFileBytes: Math.round(config.LOG_FILE_MAX_MB * 1024 * 1024),
    retentionDays: config.LOG_FILE_RETENTION_DAYS,
    maxTotalBytes: Math.round(config.LOG_FILE_MAX_TOTAL_MB * 1024 * 1024),
  };
}

/** Starts the log files when `LOG_FILE_ENABLED` is on. Safe to call once, at boot. */
export function installFileLog(config: Env, app = 'api'): FileLog | undefined {
  if (!config.LOG_FILE_ENABLED || active) return active;
  active = new FileLog(fileLogOptions(config, app));
  if (!hooked) {
    hooked = true;
    // A monitor only watches: Node still ends the process as before. It runs before the exit, so the last lines are written.
    process.on('uncaughtExceptionMonitor', (error, origin) => {
      active?.event('fatal', 'Process', origin === 'unhandledRejection' ? 'Unhandled promise rejection' : 'Uncaught exception', {}, error instanceof Error ? error.stack ?? error.message : String(error));
      active?.writer.flushSync();
    });
    process.on('exit', (code) => {
      active?.event('info', 'Process', `Process exiting with code ${code}`);
      active?.writer.closeSync();
    });
  }
  return active;
}

/** Tests only: forget the active log. */
export function resetFileLog(): void {
  active = undefined;
}
