import './bootstrap-env.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { applyBootConfig } from './system/boot-config.js';

// Stored configuration overrides must be in process.env before anything reads the environment, so the
// application modules are imported only after they have been applied.
await applyBootConfig();

const { AppModule } = await import('./app.module.js');
const { configureApp } = await import('./app.setup.js');
const { env } = await import('./config/env.js');
const { installFileLog } = await import('./common/file-log.js');
const { FileLogger } = await import('./common/file-logger.js');

const config = env();
// Every line the console logger prints is also written to the log files (docs/build/logs.md).
const files = installFileLog(config);

const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  bodyParser: false,
  logger: new FileLogger(
    {
      json: config.LOG_JSON,
      logLevels: config.NODE_ENV === 'production' ? ['log', 'warn', 'error', 'fatal'] : undefined,
    },
    files,
  ),
});
configureApp(app, config);

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 30_000;

await app.listen(config.PORT, config.HOST);
files?.event('info', 'Bootstrap', `Application started on ${config.HOST}:${config.PORT}`, {
  pid: process.pid,
  node: process.version,
  nodeEnv: config.NODE_ENV,
  timeZone: config.SCHEDULE_DEFAULT_TIMEZONE,
});
