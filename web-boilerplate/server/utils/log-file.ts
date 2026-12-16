import { resolve } from 'node:path'
import { createRedactor, type Redactor } from './log-redaction'
import { RotatingLogWriter, type RotatingLogOptions } from './rotating-log-writer'
import { getEnv, type AppEnv } from './env'

/**
 * Log files of the web server: errors and warnings only, as JSON lines in `web-DATE.N.log` and `web-error-DATE.N.log`.
 * Nothing is printed to the console and nothing reaches the browser. See docs/build/logs.md.
 */
type Fields = Record<string, unknown>

const MAX_LINE = 64 * 1024
const FIXED = new Set(['time', 'level', 'context', 'requestId', 'message', 'stack'])
// Line separator, paragraph separator and next line: JSON leaves them as they are.
const LINE_ENDS = new RegExp('[\\u2028\\u2029\\u0085]', 'g')

function oneLine(json: string): string {
  return json.replace(LINE_ENDS, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

export class WebLog {
  readonly writer: RotatingLogWriter
  private readonly now: () => number

  constructor(options: RotatingLogOptions, private readonly redactor: Redactor = createRedactor()) {
    this.now = options.now ?? Date.now
    this.writer = new RotatingLogWriter({ ...options, channels: ['error'] })
  }

  /** Writes one entry. Never throws. */
  record(level: 'info' | 'warn' | 'error' | 'fatal', context: string, message: string, extras: Fields & { error?: unknown, requestId?: string } = {}): void {
    try {
      const { error, requestId, ...rest } = extras
      const cleaned = error === undefined ? undefined : this.redactor.value(error) as { name?: string, message?: string, stack?: string } | string
      const stack = typeof cleaned === 'object' && cleaned !== null ? cleaned.stack : undefined
      const entry: Fields = {
        time: new Date(this.now()).toISOString(),
        level,
        context,
        ...(requestId ? { requestId } : {}),
        message: this.redactor.text(message),
        ...(stack ? { stack } : {}),
        ...(typeof cleaned === 'object' && cleaned !== null && cleaned.name ? { errorName: cleaned.name } : {})
      }
      for (const [key, value] of Object.entries(this.redactor.value(rest) as Fields)) {
        if (!FIXED.has(key) && value !== undefined) entry[key] = value
      }
      let line = oneLine(JSON.stringify(entry))
      if (line.length > MAX_LINE) {
        line = oneLine(JSON.stringify({ time: entry.time, level, context, message: entry.message, truncated: true }))
      }
      this.writer.write('', line)
      if (level !== 'info') this.writer.write('error', line)
    } catch {
      // A logger must never break the server.
    }
  }

  flush(timeoutMs = 2_000): Promise<void> {
    return Promise.race([this.writer.flush(), new Promise<void>(done => setTimeout(done, timeoutMs).unref())])
  }
}

export function webLogOptions(env: AppEnv): RotatingLogOptions {
  return {
    dir: resolve(process.cwd(), env.logDir ?? 'logs'),
    app: 'web',
    timeZone: env.logTimeZone,
    maxFileBytes: Math.round(env.logFileMaxMb * 1024 * 1024),
    retentionDays: env.logFileRetentionDays,
    maxTotalBytes: Math.round(env.logFileMaxTotalMb * 1024 * 1024)
  }
}

let active: WebLog | undefined
let created = false

/** The log of this server, or undefined when files are turned off. Created on first use. */
export function getWebLog(env: AppEnv): WebLog | undefined {
  if (created) return active
  created = true
  const enabled = env.logFileEnabled ?? process.env.NODE_ENV !== 'test'
  if (!enabled) return undefined
  active = new WebLog(webLogOptions(env))
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    active?.record('fatal', 'process', origin === 'unhandledRejection' ? 'Unhandled promise rejection' : 'Uncaught exception', { error })
    active?.writer.flushSync()
  })
  process.on('exit', () => active?.writer.closeSync())
  return active
}

/** Writes a server-side warning or error to the log files. Does nothing when files are off. */
export function logServer(level: 'warn' | 'error', context: string, message: string, extras: Fields & { error?: unknown, requestId?: string } = {}): void {
  try {
    getWebLog(getEnv())?.record(level, context, message, extras)
  } catch {
    // Settings that cannot be read: the server already refuses to start.
  }
}
