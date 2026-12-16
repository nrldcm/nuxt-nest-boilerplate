import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

const TABLES = ['scheduled_activities', 'scheduler_leases', 'activity_notices'];
const RECHECK_MS = 30_000;

/** Scheduling stays quiet, instead of failing, until its tables exist. */
@Injectable()
export class ScheduleSchema {
  private readonly logger = new Logger(ScheduleSchema.name);
  private ok = false;
  private checkedAt = 0;
  private warned = false;

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async ready(now = Date.now()): Promise<boolean> {
    if (this.ok) return true;
    if (now - this.checkedAt < RECHECK_MS && this.checkedAt !== 0) return false;
    this.checkedAt = now;
    const runner = this.dataSource.createQueryRunner();
    try {
      let present = true;
      for (const table of TABLES) present = present && (await runner.hasTable(table));
      this.ok = present;
    } catch (error) {
      this.logger.warn(`Could not check the scheduling tables: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      await runner.release();
    }
    if (!this.ok && !this.warned) {
      this.warned = true;
      this.logger.warn('Scheduled activities are inactive until the database migration has run');
    }
    return this.ok;
  }
}
