import { Entity, Index } from 'typeorm';
import { CreatedAtColumn, IdColumn, JsonColumn, StringColumn, UuidColumn } from '../../database/columns.js';

export type AuditOutcome = 'success' | 'denied' | 'failure';

@Entity('audit_trail')
@Index('ix_audit_trail_created_id', ['createdAt', 'id'])
@Index('ix_audit_trail_actor_created', ['actorId', 'createdAt'])
@Index('ix_audit_trail_action_created', ['action', 'createdAt'])
@Index('ix_audit_trail_resource', ['resourceType', 'resourceId', 'createdAt'])
@Index('ix_audit_trail_request_id', ['requestId'])
export class AuditTrailEntity {
  @IdColumn()
  id: string;

  @UuidColumn({ name: 'actor_id', nullable: true })
  actorId: string | null;

  @StringColumn(100)
  action: string;

  @StringColumn(50, { name: 'resource_type', nullable: true })
  resourceType: string | null;

  @StringColumn(100, { name: 'resource_id', nullable: true })
  resourceId: string | null;

  @StringColumn(20)
  outcome: AuditOutcome;

  @StringColumn(64, { nullable: true })
  ip: string | null;

  @StringColumn(255, { name: 'user_agent', nullable: true })
  userAgent: string | null;

  @StringColumn(64, { name: 'request_id', nullable: true })
  requestId: string | null;

  @JsonColumn({ nullable: true })
  details: Record<string, any> | null;

  @CreatedAtColumn()
  createdAt: Date;
}
