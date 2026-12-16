import { Entity, Index } from 'typeorm';
import { DateColumn, IdColumn, IntColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';

/** One row per HTTP request the API answered. */
@Entity('audit_logs')
@Index('ix_audit_logs_created_id', ['createdAt', 'id'])
@Index('ix_audit_logs_user_created', ['userId', 'createdAt'])
@Index('ix_audit_logs_status_created', ['statusCode', 'createdAt'])
@Index('ix_audit_logs_route_created', ['route', 'createdAt'])
@Index('ix_audit_logs_ip_created', ['ip', 'createdAt'])
@Index('ix_audit_logs_request_id', ['requestId'])
export class AuditLogEntity {
  @IdColumn()
  id: string;

  @StringColumn(64, { name: 'request_id' })
  requestId: string;

  @StringColumn(10)
  method: string;

  @StringColumn(1000)
  path: string;

  @StringColumn(255, { nullable: true })
  route: string | null;

  @IntColumn({ name: 'status_code' })
  statusCode: number;

  @IntColumn({ name: 'duration_ms' })
  durationMs: number;

  @StringColumn(64)
  ip: string;

  @UuidColumn({ name: 'user_id', nullable: true })
  userId: string | null;

  @StringColumn(512, { name: 'user_agent', nullable: true })
  userAgent: string | null;

  @StringColumn(255, { nullable: true })
  origin: string | null;

  @StringColumn(1000, { nullable: true })
  referer: string | null;

  @IntColumn({ name: 'request_bytes', nullable: true })
  requestBytes: number | null;

  @IntColumn({ name: 'response_bytes', nullable: true })
  responseBytes: number | null;

  @JsonColumn({ nullable: true })
  query: Record<string, any> | null;

  @JsonColumn({ nullable: true })
  headers: Record<string, any> | null;

  @DateColumn({ name: 'created_at' })
  createdAt: Date;
}
