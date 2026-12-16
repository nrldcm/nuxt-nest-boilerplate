import './bootstrap-env.js';
import { NestFactory } from '@nestjs/core';
import { applyBootConfig } from './system/boot-config.js';

// Runs only the notification worker: no HTTP server, no scheduled-activity runner. Start the API instances with
// NOTIFICATIONS_WORKER=false so that this process does the sending. Read docs/build/queue.md.
await applyBootConfig();
process.env.NOTIFICATIONS_WORKER = 'true';
process.env.SCHEDULER_ENABLED = 'false';

const { AppModule } = await import('./app.module.js');
const { env } = await import('./config/env.js');

const config = env();
if (!config.REDIS_URL) {
  console.error('REDIS_URL is empty, so there is no queue to work on. Set it, or run the API alone.');
  process.exit(1);
}

const { installFileLog } = await import('./common/file-log.js');
const { FileLogger } = await import('./common/file-logger.js');
// Written to logs/worker-DATE.N.log and worker-error-DATE.N.log (docs/build/logs.md). The worker logs only ids, never content.
const files = installFileLog(config, 'worker');

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: new FileLogger(
    {
      json: config.LOG_JSON,
      logLevels: config.NODE_ENV === 'production' ? ['log', 'warn', 'error', 'fatal'] : undefined,
    },
    files,
  ),
});
// SIGTERM and SIGINT close the application, which lets the running jobs finish within SYSTEM_DRAIN_TIMEOUT_MS.
app.enableShutdownHooks();
