import { Entity, Index } from 'typeorm';
import type { PolicyEffect } from '../../access-control/attributes.js';
import type { Condition } from '../../access-control/condition.js';
import {
  BooleanColumn,
  CreatedAtColumn,
  IdColumn,
  JsonColumn,
  RowVersionColumn,
  StringColumn,
  UpdatedAtColumn,
  UuidColumn,
} from '../../database/columns.js';

@Entity('policies')
@Index('uq_policies_name', ['name'], { unique: true })
export class PolicyEntity {
  @IdColumn()
  id: string;

  @StringColumn(100)
  name: string;

  @StringColumn(500, { nullable: true })
  description: string | null;

  @StringColumn(10)
  effect: PolicyEffect;

  @JsonColumn()
  actions: string[];

  @JsonColumn({ nullable: true })
  condition: Condition | null;

  @JsonColumn({ nullable: true })
  fields: string[] | null;

  @BooleanColumn({ default: true })
  enabled: boolean;

  @BooleanColumn({ name: 'is_system', default: false })
  isSystem: boolean;

  @UuidColumn({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @UuidColumn({ name: 'updated_by_id', nullable: true })
  updatedById: string | null;

  @CreatedAtColumn()
  createdAt: Date;

  @UpdatedAtColumn()
  updatedAt: Date;

  @RowVersionColumn()
  rowVersion: number;
}
