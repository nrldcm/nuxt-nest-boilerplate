import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Subject } from 'rxjs';
import type { EntityManager, Repository } from 'typeorm';
import type { AuditEvent } from './audit-event.js';
import { currentRequest } from '../common/request-context.js';
import { newId } from '../database/columns.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { TRAIL_KEY, fullName, sanitizeChanges, type FieldChanges } from './audit-changes.js';
import { AuditTrailEntity, type AuditOutcome } from './entities/audit-trail.entity.js';

export interface AuditEntry {
  action: string;
  outcome: AuditOutcome;
  actorId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  details?: Record<string, unknown>;
  /** What changed, field by field with plain before and after values: it feeds the readable audit trail. */
  changes?: FieldChanges;
  /** How the target is named right now ("Maria Santos (maria@example.com)", a role name), so the entry reads right after a rename or delete. */
  targetLabel?: string | null;
  /** The actor's name right now; looked up from the actor's id when missing. */
  actorName?: string | null;
}

const NAME_TTL_MS = 60_000;
const NAME_CACHE_MAX = 500;

const SECRET_KEY = /pass|secret|token|code|hash|authorization/i;

function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 4) return '[TRUNCATED]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [key, SECRET_KEY.test(key) ? '[REDACTED]' : redact(v, depth + 1)]),
  );
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  private readonly emitter = new Subject<AuditEvent>();
  private readonly names = new Map<string, { name: string | null; at: number }>();
  readonly events$ = this.emitter.asObservable();

  constructor(@InjectRepository(AuditTrailEntity) private readonly trail: Repository<AuditTrailEntity>) {}

  /**
   * Inside a transaction (`manager`), a failure rolls the operation back. Outside one,
   * a failure is logged and never breaks the request that triggered it.
   */
  async record(entry: AuditEntry, manager?: EntityManager): Promise<void> {
    const request = currentRequest();
    const details = await this.withTrail(entry, manager);
    const row: AuditTrailEntity = {
      id: newId(),
      actorId: entry.actorId ?? null,
      action: entry.action,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      outcome: entry.outcome,
      ip: request?.ip ?? null,
      userAgent: request?.userAgent ?? null,
      requestId: request?.requestId ?? null,
      details: details ? (redact(details) as Record<string, unknown>) : null,
      createdAt: new Date(),
    };
    if (manager) {
      await manager.getRepository(AuditTrailEntity).insert(row);
      this.emit(row, true);
      return;
    }
    try {
      await this.trail.insert(row);
      this.emit(row, false);
    } catch (error) {
      this.logger.error(`Failed to write the audit trail for ${entry.action}`, error instanceof Error ? error.stack : error);
    }
  }

  private async withTrail(entry: AuditEntry, manager?: EntityManager): Promise<Record<string, unknown> | undefined> {
    const changes = sanitizeChanges(entry.changes);
    const target = entry.targetLabel?.trim() || undefined;
    const actor = entry.actorName?.trim() || (entry.actorId ? await this.nameOf(entry.actorId, manager) : null) || undefined;
    if (!changes && !target && !actor) return entry.details;
    return { ...entry.details, [TRAIL_KEY]: { ...(actor ? { actor } : {}), ...(target ? { target: target.slice(0, 200) } : {}), ...(changes ? { changes } : {}) } };
  }

  /**
   * The person's name at this moment, kept briefly so a burst of writes costs one lookup. Inside a caller's
   * transaction the lookup uses that transaction: another connection could wait on a row the caller just changed.
   */
  private async nameOf(userId: string, manager?: EntityManager): Promise<string | null> {
    const cached = this.names.get(userId);
    if (cached && Date.now() - cached.at < NAME_TTL_MS) return cached.name;
    let name: string | null = null;
    try {
      const user = await (manager ?? this.trail.manager).getRepository(UserEntity).findOne({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } });
      name = user ? fullName(user) || null : null;
    } catch {
      return null;
    }
    if (this.names.size >= NAME_CACHE_MAX) this.names.clear();
    this.names.set(userId, { name, at: Date.now() });
    return name;
  }

  private emit(row: AuditTrailEntity, transactional: boolean): void {
    this.emitter.next({
      id: row.id,
      action: row.action,
      outcome: row.outcome,
      actorId: row.actorId,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      details: row.details,
      ip: row.ip,
      userAgent: row.userAgent,
      requestId: row.requestId,
      createdAt: row.createdAt,
      transactional,
    });
  }
}
