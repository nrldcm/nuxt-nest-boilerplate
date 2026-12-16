import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, type DataSource } from 'typeorm';
import { isTimeZone } from '../common/time-zone.js';
import type { Env } from '../config/env.js';
import { bootState } from './boot-config.js';
import { CONFIG_REGISTRY } from './config-registry.js';
import { ConfigValueEntity } from './entities/config-value.entity.js';

const REFRESH_MS = 10_000;
const HOT_KEYS = CONFIG_REGISTRY.filter((definition) => definition.service === 'api' && definition.reload === 'hot' && !definition.bootstrap).map((definition) => definition.key);

/**
 * Values that change without a restart. Other instances pick a change up within REFRESH_MS; the instance
 * that saved it refreshes at once. Without the console, or in safe mode, the environment value is used.
 */
@Injectable()
export class RuntimeConfigService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RuntimeConfigService.name);
  private readonly hot = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private warned = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get active(): boolean {
    return this.config.get('SYSTEM_CONSOLE_ENABLED', { infer: true }) && !bootState().safeMode.active;
  }

  async onModuleInit(): Promise<void> {
    if (!this.active) return;
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    if (!this.active) return;
    try {
      const rows = await this.dataSource.getRepository(ConfigValueEntity).find({ where: { service: 'api', key: In(HOT_KEYS) } });
      this.hot.clear();
      for (const row of rows) if (row.value !== null) this.hot.set(row.key, row.value);
      this.warned = false;
    } catch (error) {
      if (!this.warned) this.logger.warn(`Runtime configuration is not available yet: ${error instanceof Error ? error.message : 'unknown error'}`);
      this.warned = true;
    }
  }

  scheduleTimeZone(): string {
    const value = this.hot.get('SCHEDULE_DEFAULT_TIMEZONE');
    return value && isTimeZone(value) ? value : this.config.get('SCHEDULE_DEFAULT_TIMEZONE', { infer: true });
  }

  missedGraceMinutes(): number {
    const value = Number(this.hot.get('SCHEDULE_MISSED_GRACE_MINUTES'));
    return Number.isInteger(value) && value >= 1 && value <= 1440 ? value : this.config.get('SCHEDULE_MISSED_GRACE_MINUTES', { infer: true });
  }
}
