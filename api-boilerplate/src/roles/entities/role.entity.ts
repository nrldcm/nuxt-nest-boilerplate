import { Entity, Index, OneToMany, type Relation } from 'typeorm';
import {
  BooleanColumn,
  CreatedAtColumn,
  IdColumn,
  IntColumn,
  RowVersionColumn,
  StringColumn,
  UpdatedAtColumn,
} from '../../database/columns.js';
import { RoleGrantEntity } from './role-grant.entity.js';

@Entity('roles')
@Index('uq_roles_name', ['name'], { unique: true })
export class RoleEntity {
  @IdColumn()
  id: string;

  @StringColumn(64)
  name: string;

  @StringColumn(255, { nullable: true })
  description: string | null;

  @IntColumn()
  level: number;

  @BooleanColumn({ name: 'is_system', default: false })
  isSystem: boolean;

  @OneToMany(() => RoleGrantEntity, (grant) => grant.role)
  grants?: Relation<RoleGrantEntity>[];

  @CreatedAtColumn()
  createdAt: Date;

  @UpdatedAtColumn()
  updatedAt: Date;

  @RowVersionColumn()
  rowVersion: number;
}
