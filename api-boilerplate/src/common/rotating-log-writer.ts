import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, write as writeCallback, writeFileSync, writeSync } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const writeAsync = promisify(writeCallback);

const DAY_MS = 86_400_000;
/** A file changed this recently may be in use by another process: the size cap leaves it alone. */
const IN_USE_MS = 60_000;
const WRITE_CHUNK_BYTES = 32 * 1024;

export interface RotatingLogOptions {
  /** Folder for the files. Created (owner only) when missing. Only files of this writer are ever deleted from it. */
  dir: string;
  /** Start of every file name: `api` gives `api-2026-12-16.1.log`. */
  app: string;
  /** Extra file kinds, each with its own files: `error` gives `api-error-2026-12-16.1.log`. The main kind is `''`. */
  channels?: readonly string[];
  /** IANA time zone that decides when a new day (a new file) starts. */
  timeZone: string;
  /** A new part starts when a file would grow past this. */
  maxFileBytes: number;
  /** Files whose day is older than this many days are deleted; 0 keeps them. */
  retentionDays: number;
  /** The oldest files are deleted while all files together exceed this; 0 means no cap. */
  maxTotalBytes: number;
  now?: () => number;
  flushIntervalMs?: number;
  /** How long to wait before trying again after a write failed. */
  retryDelayMs?: number;
  /** Per channel. When it is full the oldest lines are dropped. */
  maxBufferBytes?: number;
  /** Tests only: pretend to be another process. */
  processId?: number;
  isProcessAlive?: (pid: number) => boolean;
  /** Where the writer says that something is wrong. Default: console.warn. */
  warn?: (message: string) => void;
}

interface Channel {
  suffix: string;
  lines: string[];
  lengths: number[];
  bytes: number;
  dropped: number;
  fd?: number;
  date?: string;
  part: number;
  size: number;
  path?: string;
  /** The last write failed half way: start the next one on a new line. */
  needsNewline: boolean;
}

export interface ParsedLogName {
  channel: string;
  date: string;
  part: number;
  pid?: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Writes JSON lines to `<app>[-<channel>]-<day>.<part>.log` files. See docs/build/logs.md. */
export class RotatingLogWriter {
  private readonly channels = new Map<string, Channel>();
  private readonly pattern: RegExp;
  private readonly format: Intl.DateTimeFormat;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;
  private readonly flushIntervalMs: number;
  private readonly retryDelayMs: number;
  private readonly maxBufferBytes: number;
  private readonly pid: number;
  private readonly ownerFile: string;
  /** Empty when this process owns the plain names; `p1234` when another live process already does. */
  private readonly tag: string;
  private chain: Promise<void> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  private paused = false;
  private failing = false;
  private closed = false;
  private sweeping?: Promise<void>;

  constructor(private readonly options: RotatingLogOptions) {
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? ((message) => console.warn(message));
    this.flushIntervalMs = options.flushIntervalMs ?? 250;
    this.retryDelayMs = options.retryDelayMs ?? 30_000;
    this.maxBufferBytes = options.maxBufferBytes ?? 4 * 1024 * 1024;
    this.pid = options.processId ?? process.pid;
    this.format = this.dateFormat(options.timeZone);
    for (const suffix of new Set(['', ...(options.channels ?? [])])) {
      this.channels.set(suffix, { suffix, lines: [], lengths: [], bytes: 0, dropped: 0, part: 0, size: 0, needsNewline: false });
    }
    const kinds = [...this.channels.keys()].filter(Boolean).map(escapeRegExp);
    const kind = kinds.length > 0 ? `(?:-(${kinds.join('|')}))?` : '()';
    this.pattern = new RegExp(`^${escapeRegExp(options.app)}${kind}-(\\d{4}-\\d{2}-\\d{2})\\.(\\d+)(?:\\.p(\\d+))?\\.log$`);
    this.ownerFile = join(options.dir, `.${options.app}.owner`);
    this.tag = this.claimOwnership();
  }

  /** Adds one line (without line break). Never throws, never waits for the disk. */
  write(channel: string, line: string): void {
    try {
      const target = this.channels.get(channel);
      if (!target || this.closed) return;
      const text = `${line}\n`;
      const length = Buffer.byteLength(text);
      if (target.bytes + length > this.maxBufferBytes) this.dropOldest(target, length);
      target.lines.push(text);
      target.lengths.push(length);
      target.bytes += length;
      this.schedule();
    } catch {
      // A logger must never break the application.
    }
  }

  /** Writes everything buffered so far. Resolves when it is done or failed; never rejects. */
  flush(): Promise<void> {
    this.chain = this.chain.then(() => this.drain()).catch(() => undefined);
    return this.chain;
  }

  /** Flushes and closes the files, waiting at most `timeoutMs` for a slow disk. */
  async close(timeoutMs = 2_000): Promise<void> {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    let waiting: NodeJS.Timeout | undefined;
    await Promise.race([this.flush(), new Promise<void>((resolve) => (waiting = setTimeout(resolve, timeoutMs)))]);
    clearTimeout(waiting);
    this.closeSync();
  }

  /** For the last moments of a process (crash, exit): writes what is left and releases the files. */
  closeSync(): void {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    try {
      this.flushSync();
    } finally {
      this.closed = true;
      for (const channel of this.channels.values()) this.closeFile(channel);
      this.releaseOwnership();
    }
  }

  /** Writes what is buffered without waiting for the event loop. */
  flushSync(): void {
    for (const channel of this.channels.values()) {
      if (channel.lines.length === 0 && channel.dropped === 0) continue;
      try {
        const lines = this.takeLines(channel);
        const written = this.writeLinesSync(channel, lines);
        if (written < lines.length) this.putBack(channel, lines.slice(written));
      } catch {
        // Nothing more can be done while the process is going away.
      }
    }
  }

  /** The path of the file a channel writes to now, or undefined before its first write. */
  currentFile(channel = ''): string | undefined {
    return this.channels.get(channel)?.path;
  }

  /** The lines waiting for the disk, for tests and diagnostics. */
  pending(channel = ''): number {
    return this.channels.get(channel)?.lines.length ?? 0;
  }

  /** Name of the current file kind, parsed. Undefined when the name is not one of this writer's. */
  parse(name: string): ParsedLogName | undefined {
    const match = this.pattern.exec(name);
    if (!match) return undefined;
    return { channel: match[1] ?? '', date: match[2]!, part: Number(match[3]), ...(match[4] ? { pid: Number(match[4]) } : {}) };
  }

  /**
   * Deletes the files past the retention days, then the oldest ones while the total is over the cap.
   * Only regular files with this writer's exact name pattern, directly in its folder.
   */
  sweep(): Promise<void> {
    this.sweeping ??= this.doSweep()
      .catch(() => undefined)
      .finally(() => (this.sweeping = undefined));
    return this.sweeping;
  }

  /** The day (YYYY-MM-DD) of a moment in the configured time zone. */
  dayOf(time: number): string {
    const parts = this.format.formatToParts(time);
    const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
    return `${pick('year')}-${pick('month')}-${pick('day')}`;
  }

  // -- internals ---------------------------------------------------------------------------------------------

  private dateFormat(timeZone: string): Intl.DateTimeFormat {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      this.warn(`Log files: "${timeZone}" is not a time zone, using UTC.`);
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });
    }
  }

  private schedule(): void {
    if (this.timer || this.paused || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.flushIntervalMs);
    this.timer.unref();
  }

  private dropOldest(channel: Channel, incoming: number): void {
    let drop = 0;
    let freed = 0;
    while (drop < channel.lines.length && channel.bytes - freed + incoming > this.maxBufferBytes) {
      freed += channel.lengths[drop]!;
      drop += 1;
    }
    channel.lines.splice(0, drop);
    channel.lengths.splice(0, drop);
    channel.bytes -= freed;
    channel.dropped += drop;
  }

  private takeLines(channel: Channel): string[] {
    const lines = channel.lines;
    channel.lines = [];
    channel.lengths = [];
    channel.bytes = 0;
    if (channel.dropped > 0) {
      const dropped = channel.dropped;
      channel.dropped = 0;
      const message = `${dropped} log lines were dropped because they could not be written fast enough or the disk was unavailable`;
      this.warn(`Log files: ${message}.`);
      lines.unshift(`${JSON.stringify({ time: new Date(this.now()).toISOString(), level: 'warn', context: 'LogFile', message, dropped })}\n`);
    }
    return lines;
  }

  /** Puts lines that could not be written back in front of the new ones, within the buffer limit. */
  private putBack(channel: Channel, lines: string[]): void {
    const lengths = lines.map((line) => Buffer.byteLength(line));
    channel.lines = [...lines, ...channel.lines];
    channel.lengths = [...lengths, ...channel.lengths];
    channel.bytes += lengths.reduce((sum, length) => sum + length, 0);
    this.dropOldest(channel, 0);
  }

  private async drain(): Promise<void> {
    for (const channel of this.channels.values()) {
      if (channel.lines.length === 0 && channel.dropped === 0) continue;
      const lines = this.takeLines(channel);
      const progress = { done: 0 };
      try {
        await this.writeLines(channel, lines, progress);
        this.recovered();
      } catch (error) {
        this.failed(error);
        this.putBack(channel, lines.slice(progress.done));
        // A write that failed half way may have left a partial line: the next write starts on a new line.
        if (channel.fd !== undefined) channel.needsNewline = true;
      }
    }
    if (!this.paused && !this.closed && [...this.channels.values()].some((channel) => channel.lines.length > 0)) this.schedule();
  }

  private failed(error: unknown): void {
    if (!this.failing) {
      this.failing = true;
      this.warn(`Log files: cannot write to "${this.options.dir}" (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}). The application keeps running; trying again in ${Math.round(this.retryDelayMs / 1000)} seconds.`);
    }
    this.paused = true;
    clearTimeout(this.retryTimer);
    if (this.closed) return;
    this.retryTimer = setTimeout(() => {
      this.paused = false;
      void this.flush();
    }, this.retryDelayMs);
    this.retryTimer.unref();
  }

  private recovered(): void {
    if (!this.failing) return;
    this.failing = false;
    this.paused = false;
    this.warn(`Log files: writing to "${this.options.dir}" works again.`);
  }

  /** Writes lines in order, starting new files at midnight and when a file is full. Counts the written ones in `progress`. */
  private async writeLines(channel: Channel, lines: string[], progress: { done: number }): Promise<void> {
    let batch: string[] = [];
    let batchBytes = 0;
    const out = async () => {
      if (batch.length === 0) return;
      const text = (channel.needsNewline ? '\n' : '') + batch.join('');
      await this.writeAll(channel.fd!, Buffer.from(text));
      channel.needsNewline = false;
      channel.size += Buffer.byteLength(text);
      progress.done += batch.length;
      batch = [];
      batchBytes = 0;
    };
    this.ensureOpen(channel);
    for (const line of lines) {
      const length = Buffer.byteLength(line);
      if (channel.size + batchBytes > 0 && channel.size + batchBytes + length > this.options.maxFileBytes) {
        await out();
        this.openNextPart(channel);
      }
      batch.push(line);
      batchBytes += length;
      // Small writes, so the event loop gets its turn between them.
      if (batchBytes >= WRITE_CHUNK_BYTES) await out();
    }
    await out();
  }

  private writeLinesSync(channel: Channel, lines: string[]): number {
    let done = 0;
    this.ensureOpen(channel);
    for (const line of lines) {
      const length = Buffer.byteLength(line);
      if (channel.size > 0 && channel.size + length > this.options.maxFileBytes) this.openNextPart(channel);
      const buffer = Buffer.from((channel.needsNewline ? '\n' : '') + line);
      let offset = 0;
      while (offset < buffer.length) offset += writeSync(channel.fd!, buffer, offset, buffer.length - offset);
      channel.needsNewline = false;
      channel.size += buffer.length;
      done += 1;
    }
    return done;
  }

  private async writeAll(fd: number, buffer: Buffer): Promise<void> {
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await writeAsync(fd, buffer, offset, buffer.length - offset, null);
      offset += bytesWritten;
    }
  }

  private fileName(channel: Channel, date: string, part: number): string {
    const kind = channel.suffix ? `-${channel.suffix}` : '';
    return `${this.options.app}${kind}-${date}.${part}${this.tag ? `.${this.tag}` : ''}.log`;
  }

  /** Makes sure the channel has a file for today's date. */
  private ensureOpen(channel: Channel): void {
    const date = this.dayOf(this.now());
    if (channel.fd !== undefined && channel.date === date) return;
    this.closeFile(channel);
    mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
    const existing = readdirSync(this.options.dir)
      .map((name) => this.parse(name))
      .filter((file): file is ParsedLogName => file !== undefined && file.channel === channel.suffix && file.date === date);
    const own = existing.filter((file) => (file.pid === undefined ? '' : `p${file.pid}`) === this.tag);
    let part = own.length > 0 ? Math.max(...own.map((file) => file.part)) : Math.max(0, ...existing.map((file) => file.part)) + 1;
    let size: number;
    try {
      size = statSync(join(this.options.dir, this.fileName(channel, date, part))).size;
    } catch {
      size = 0;
    }
    if (size >= this.options.maxFileBytes) {
      part += 1;
      size = 0;
    }
    this.openFile(channel, date, part, size);
  }

  private openNextPart(channel: Channel): void {
    this.closeFile(channel);
    this.openFile(channel, channel.date ?? this.dayOf(this.now()), channel.part + 1, 0);
  }

  private openFile(channel: Channel, date: string, part: number, size: number): void {
    const path = join(this.options.dir, this.fileName(channel, date, part));
    channel.fd = openSync(path, 'a', 0o600);
    channel.date = date;
    channel.part = part;
    channel.size = size;
    channel.path = path;
    void this.sweep();
  }

  private closeFile(channel: Channel): void {
    if (channel.fd === undefined) return;
    try {
      closeSync(channel.fd);
    } catch {
      // Already closed.
    }
    channel.fd = undefined;
  }

  private claimOwnership(): string {
    const isAlive = this.options.isProcessAlive ?? alive;
    try {
      mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          writeFileSync(this.ownerFile, String(this.pid), { flag: 'wx', mode: 0o600 });
          return '';
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return '';
        }
        const owner = Number.parseInt(readFileSync(this.ownerFile, 'utf8'), 10);
        if (owner === this.pid) return '';
        if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return `p${this.pid}`;
        unlinkSync(this.ownerFile);
      }
    } catch {
      // The folder is not usable yet: writing will report it, and try again later.
    }
    return '';
  }

  private releaseOwnership(): void {
    if (this.tag) return;
    try {
      if (Number.parseInt(readFileSync(this.ownerFile, 'utf8'), 10) === this.pid) unlinkSync(this.ownerFile);
    } catch {
      // Already gone.
    }
  }

  private async doSweep(): Promise<void> {
    const { dir, retentionDays, maxTotalBytes } = this.options;
    const open = new Set([...this.channels.values()].map((channel) => channel.path).filter(Boolean));
    const today = this.dayOf(this.now());
    const cutoff = retentionDays > 0 ? new Date(Date.parse(`${today}T00:00:00Z`) - retentionDays * DAY_MS).toISOString().slice(0, 10) : undefined;
    const files: { path: string; date: string; part: number; size: number; modified: number }[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const parsed = entry.isFile() ? this.parse(entry.name) : undefined;
      if (!parsed) continue;
      const path = join(dir, entry.name);
      try {
        const info = await stat(path);
        files.push({ path, date: parsed.date, part: parsed.part, size: info.size, modified: info.mtimeMs });
      } catch {
        // Deleted by someone else meanwhile.
      }
    }
    files.sort((a, b) => (a.date === b.date ? a.part - b.part : a.date < b.date ? -1 : 1));
    const remove = async (file: { path: string; size: number }) => {
      try {
        await unlink(file.path);
        return true;
      } catch {
        return false;
      }
    };
    let total = files.reduce((sum, file) => sum + file.size, 0);
    const kept: typeof files = [];
    for (const file of files) {
      if (cutoff && file.date < cutoff && !open.has(file.path) && (await remove(file))) total -= file.size;
      else kept.push(file);
    }
    if (maxTotalBytes <= 0) return;
    for (const file of kept) {
      if (total <= maxTotalBytes) break;
      if (open.has(file.path) || Math.abs(this.now() - file.modified) < IN_USE_MS) continue;
      if (await remove(file)) total -= file.size;
    }
  }
}
