import { Entity, PrimaryColumn } from 'typeorm';
import { JsonColumn, UpdatedAtColumn, UuidColumn } from '../../database/columns.js';

@Entity('app_settings')
export class AppSettingEntity {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  key: string;

  @JsonColumn()
  value: unknown;

  @UuidColumn({ name: 'updated_by_id', nullable: true })
  updatedById: string | null;

  @UpdatedAtColumn()
  updatedAt: Date;
}
