import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { getFileLog } from './file-log.js';

/** Writes the last lines to the log files when the application stops, waiting at most two seconds for the disk. */
class FileLogShutdown implements OnApplicationShutdown {
  async onApplicationShutdown(signal?: string): Promise<void> {
    const files = getFileLog();
    if (!files) return;
    files.event('info', 'Bootstrap', signal ? `Application stopping (${signal})` : 'Application stopping');
    await files.flush(2_000);
  }
}

@Module({ providers: [FileLogShutdown] })
export class FileLogModule {}
