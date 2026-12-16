import type { AuditOutcome } from './entities/audit-trail.entity.js';

/** Emitted by AuditService.record() after the row was written. */
export interface AuditEvent {
  id: string;
  action: string;
  outcome: AuditOutcome;
  actorId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: Date;
  /** Written inside a caller's transaction: it may not be committed yet, or may roll back. */
  transactional: boolean;
}
