import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Server } from 'node:http';
import type { DataSource } from 'typeorm';
import type { Env } from '../config/env.js';
import { DrainState } from './drain-state.js';
import { InstancesService } from './instances.service.js';
import { ProcessControl } from './process-control.js';

/**
 * Graceful self-exit: stop taking requests, finish the ones in flight, close the database pools and
 * exit with code 0. The process manager starts the app again. Nothing here runs a command.
 */
@Injectable()
export class RestartService {
  private readonly logger = new Logger(RestartService.name);
  private readonly drainTimeoutMs: number;
  private running?: Promise<void>;

  constructor(
    private readonly instances: InstancesService,
    private readonly drain: DrainState,
    private readonly adapter: HttpAdapterHost,
    private readonly processControl: ProcessControl,
    @InjectDataSource() private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    this.drainTimeoutMs = config.get('SYSTEM_DRAIN_TIMEOUT_MS', { infer: true });
    this.instances.onRestart = () => void this.restart();
  }

  restart(): Promise<void> {
    this.running ??= this.run();
    return this.running;
  }

  private async run(): Promise<void> {
    this.logger.warn('Restart requested: draining this instance');
    this.drain.begin();
    await this.instances.markStatus('draining').catch((error: unknown) => this.logFailure('mark draining', error));
    await this.stopAccepting();
    await this.instances.markStatus('restarting').catch((error: unknown) => this.logFailure('mark restarting', error));
    if (this.dataSource.isInitialized) await this.dataSource.destroy().catch((error: unknown) => this.logFailure('close the database', error));
    this.processControl.exit(0);
  }

  private stopAccepting(): Promise<void> {
    const server = this.adapter.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server?.listening) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.logger.warn('Drain timeout reached: closing the remaining connections');
        server.closeAllConnections();
        resolve();
      }, this.drainTimeoutMs);
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
      server.closeIdleConnections();
    });
  }

  private logFailure(step: string, error: unknown): void {
    this.logger.error(`Could not ${step}: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}
