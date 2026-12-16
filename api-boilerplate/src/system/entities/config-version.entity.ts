import { Entity, Index } from 'typeorm';
import { CreatedAtColumn, DateColumn, IdColumn, IntColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';
import { TextColumn } from '../../notifications/entities/text-column.js';

export const CONFIG_TARGETS = ['api', 'web'] as const;
export type ConfigTarget = (typeof CONFIG_TARGETS)[number];
export const CONFIG_VERSION_STATUSES = ['pending', 'applied', 'rejected', 'superseded'] as const;
export type ConfigVersionStatus = (typeof CONFIG_VERSION_STATUSES)[number];

/** One entry of a version's diff. For secret keys `from` and `to` are fingerprints, never values. */
export interface ConfigChange {
  key: string;
  secret: boolean;
  from: string | null;
  to: string | null;
}

@Entity('config_versions')
@Index('uq_config_versions_service_version', ['service', 'version'], { unique: true })
@Index('ix_config_versions_service_created', ['service', 'createdAt'])
export class ConfigVersionEntity {
  @IdColumn()
  id: string;

  @IntColumn()
  version: number;

  @StringColumn(10)
  service: ConfigTarget;

  @JsonColumn()
  changes: ConfigChange[];

  @StringColumn(500)
  reason: string;

  @StringColumn(12)
  status: ConfigVersionStatus;

  @UuidColumn({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @UuidColumn({ name: 'approved_by_id', nullable: true })
  approvedById: string | null;

  @CreatedAtColumn()
  createdAt: Date;

  @DateColumn({ name: 'applied_at', nullable: true })
  appliedAt: Date | null;

  @IntColumn({ name: 'restored_from_version', nullable: true })
  restoredFromVersion: number | null;

  /** Every override as it stands after this version, sealed with CONFIG_MASTER_KEY. */
  @TextColumn({ name: 'snapshot_enc' })
  snapshotEnc: string;
}
