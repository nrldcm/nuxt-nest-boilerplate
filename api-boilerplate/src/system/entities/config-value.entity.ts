import { Entity, PrimaryColumn } from 'typeorm';
import { IntColumn, StringColumn, UpdatedAtColumn } from '../../database/columns.js';
import { TextColumn } from '../../notifications/entities/text-column.js';
import type { ConfigTarget } from './config-version.entity.js';

@Entity('config_values')
export class ConfigValueEntity {
  @PrimaryColumn({ type: 'varchar', length: 10 })
  service: ConfigTarget;

  @PrimaryColumn({ type: 'varchar', length: 100 })
  key: string;

  @TextColumn({ nullable: true })
  value: string | null;

  @TextColumn({ name: 'value_enc', nullable: true })
  valueEnc: string | null;

  @StringColumn(8, { nullable: true })
  fingerprint: string | null;

  @StringColumn(4, { nullable: true })
  last4: string | null;

  @IntColumn()
  version: number;

  @UpdatedAtColumn()
  updatedAt: Date;
}
