import { Entity, Index, JoinTable, ManyToMany } from 'typeorm';
import type { UserStatus } from '../../access-control/attributes.js';
import {
  CreatedAtColumn,
  DB_TYPE,
  DateColumn,
  DeletedAtColumn,
  IdColumn,
  IntColumn,
  RowVersionColumn,
  StringColumn,
  UpdatedAtColumn,
  UuidColumn,
} from '../../database/columns.js';
import { RoleEntity } from '../../roles/entities/role.entity.js';

const PHONE_INDEX_FILTER = { postgres: '"phone" IS NOT NULL', mysql: undefined, mssql: '[phone] IS NOT NULL' }[DB_TYPE];
const NOW_DEFAULT = { postgres: 'now()', mysql: 'CURRENT_TIMESTAMP(3)', mssql: 'getdate()' }[DB_TYPE];

@Entity('users')
@Index('uq_users_email', ['email'], { unique: true })
@Index('uq_users_phone', ['phone'], { unique: true, ...(PHONE_INDEX_FILTER ? { where: PHONE_INDEX_FILTER } : {}) })
@Index('ix_users_department_created', ['department', 'createdAt'])
@Index('ix_users_created_at', ['createdAt'])
@Index('ix_users_last_name', ['lastName'])
@Index('ix_users_status_created', ['status', 'createdAt'])
@Index('ix_users_created_by_created', ['createdById', 'createdAt'])
export class UserEntity {
  @IdColumn()
  id: string;

  @StringColumn(320)
  email: string;

  @StringColumn(255, { name: 'password_hash', select: false, nullable: true })
  passwordHash?: string | null;

  @StringColumn(100, { name: 'first_name' })
  firstName: string;

  @StringColumn(100, { name: 'last_name' })
  lastName: string;

  @StringColumn(100, { nullable: true })
  department: string | null;

  @StringColumn(20)
  status: UserStatus;

  @IntColumn({ name: 'failed_login_count', default: 0 })
  failedLoginCount: number;

  @DateColumn({ name: 'locked_until', nullable: true })
  lockedUntil: Date | null;

  @DateColumn({ name: 'last_login_at', nullable: true })
  lastLoginAt: Date | null;

  @DateColumn({ name: 'password_changed_at', nullable: true })
  passwordChangedAt: Date | null;

  @DateColumn({ name: 'sessions_valid_after', nullable: true })
  sessionsValidAfter: Date | null;

  @UuidColumn({ name: 'created_by_id', nullable: true })
  createdById: string | null;

  @StringColumn(20, { nullable: true })
  phone: string | null;

  @DateColumn({ name: 'phone_verified_at', nullable: true })
  phoneVerifiedAt: Date | null;

  // Defaults to now: admin-created users and the seed count as verified; self sign-up passes null explicitly.
  @DateColumn({ name: 'email_verified_at', nullable: true, default: () => NOW_DEFAULT })
  emailVerifiedAt: Date | null;

  @StringColumn(20, { name: 'signup_source', default: 'admin' })
  signupSource: 'admin' | 'self' | 'social';

  @UuidColumn({ name: 'approved_by_id', nullable: true })
  approvedById: string | null;

  @DateColumn({ name: 'approved_at', nullable: true })
  approvedAt: Date | null;

  @ManyToMany(() => RoleEntity)
  @JoinTable({
    name: 'user_roles',
    joinColumn: { name: 'user_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'role_id', referencedColumnName: 'id' },
  })
  roles?: RoleEntity[];

  @CreatedAtColumn()
  createdAt: Date;

  @UpdatedAtColumn()
  updatedAt: Date;

  @DeletedAtColumn()
  deletedAt: Date | null;

  @RowVersionColumn()
  rowVersion: number;
}
