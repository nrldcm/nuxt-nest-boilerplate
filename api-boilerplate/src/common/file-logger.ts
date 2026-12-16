import { ConsoleLogger, type ConsoleLoggerOptions, type LogLevel } from '@nestjs/common';
import type { FileLog } from './file-log.js';

/** The usual console logger, which also writes every line it prints to the log files. */
export class FileLogger extends ConsoleLogger {
  constructor(
    options: ConsoleLoggerOptions,
    private readonly files: FileLog | undefined,
  ) {
    super(options);
  }

  protected override printMessages(messages: unknown[], context?: string, logLevel?: LogLevel, writeStreamType?: 'stdout' | 'stderr', errorStack?: unknown, params?: Record<string, unknown>): void {
    super.printMessages(messages, context, logLevel, writeStreamType, errorStack, params);
    this.files?.record(logLevel ?? 'log', context, messages, errorStack, params);
  }
}
