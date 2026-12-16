import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, IntColumn, StringColumn } from '../../database/columns.js';
import type { ConfigTarget } from './config-version.entity.js';

export const INSTANCE_STATUSES = ['online', 'draining', 'restarting', 'offline'] as const;
export type InstanceStatus = (typeof INSTANCE_STATUSES)[number];
export const RESTART_MODES = ['single', 'rolling', 'all'] as const;
export type RestartMode = (typeof RESTART_MODES)[number];

@Entity('service_instances')
@Index('ix_service_instances_service_seen', ['service', 'lastSeenAt'])
@Index('ix_service_instances_restart_request', ['restartRequestId'])
export class ServiceInstanceEntity {
  @IdColumn()
  id: string;

  @StringColumn(10)
  service: ConfigTarget;

  @StringColumn(255)
  hostname: string;

  @IntColumn()
  pid: number;

  @StringColumn(40)
  version: string;

  @IntColumn({ name: 'config_version' })
  configVersion: number;

  @DateColumn({ name: 'started_at' })
  startedAt: Date;

  @DateColumn({ name: 'last_seen_at' })
  lastSeenAt: Date;

  @StringColumn(12)
  status: InstanceStatus;

  @IntColumn({ name: 'memory_mb', nullable: true })
  memoryMb: number | null;

  @DateColumn({ name: 'restart_requested_at', nullable: true })
  restartRequestedAt: Date | null;

  @StringColumn(10, { name: 'restart_mode', nullable: true })
  restartMode: RestartMode | null;

  @StringColumn(36, { name: 'restart_request_id', nullable: true })
  restartRequestId: string | null;
}
