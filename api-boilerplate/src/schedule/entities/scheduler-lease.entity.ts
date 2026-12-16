import { Entity, PrimaryColumn } from 'typeorm';
import { DateColumn, StringColumn } from '../../database/columns.js';

@Entity('scheduler_leases')
export class SchedulerLeaseEntity {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  name: string;

  @StringColumn(36)
  holder: string;

  @DateColumn({ name: 'expires_at' })
  expiresAt: Date;
}
