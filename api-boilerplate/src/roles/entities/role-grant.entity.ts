import { Entity, Index, JoinColumn, ManyToOne, type Relation } from 'typeorm';
import type { Condition } from '../../access-control/condition.js';
import { DB_TYPE, IdColumn, JsonColumn, UuidColumn } from '../../database/columns.js';
import { PermissionEntity } from './permission.entity.js';
import { RoleEntity } from './role.entity.js';

// MySQL already creates an index for every foreign key column.
const permissionIdIndex = DB_TYPE === 'mysql' ? () => undefined : Index('ix_role_permissions_permission_id', ['permissionId']);

@Entity('role_permissions')
@Index('uq_role_permissions_role_permission', ['roleId', 'permissionId'], { unique: true })
@permissionIdIndex
export class RoleGrantEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'role_id' })
  roleId: string;

  @UuidColumn({ name: 'permission_id' })
  permissionId: string;

  @JsonColumn({ nullable: true })
  condition: Condition | null;

  @JsonColumn({ nullable: true })
  fields: string[] | null;

  @ManyToOne(() => RoleEntity, (role) => role.grants, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'role_id' })
  role?: Relation<RoleEntity>;

  @ManyToOne(() => PermissionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'permission_id' })
  permission?: Relation<PermissionEntity>;
}
