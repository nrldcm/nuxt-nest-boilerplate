import { Entity, Index } from 'typeorm';
import { CreatedAtColumn, IdColumn, StringColumn } from '../../database/columns.js';

@Entity('permissions')
@Index('uq_permissions_code', ['code'], { unique: true })
export class PermissionEntity {
  @IdColumn()
  id: string;

  @StringColumn(100)
  code: string;

  @StringColumn(255)
  description: string;

  @CreatedAtColumn()
  createdAt: Date;
}
