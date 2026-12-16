import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { PasswordHasher } from '@nestjs/authentication';
import { DataSource, In, type EntityManager } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import { assertCanAssign, unassignableGrants, type RuleInput } from '../access-control/delegation.js';
import type { UserStatus } from '../access-control/attributes.js';
import type { Action } from '../access-control/permissions.js';
import { change, diffFields, personLabel } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { ListSessionsQuery } from '../auth/sessions/sessions.schemas.js';
import { sessionLabel } from '../auth/sessions/session-view.js';
import { SessionsService, type SessionList } from '../auth/sessions/sessions.service.js';
import { toPage, type Page } from '../common/http/pagination.js';
import { passwordContainsIdentity } from '../common/validation.js';
import { newId } from '../database/columns.js';
import { ReadReplica } from '../database/read-replica.js';
import { isUniqueViolation } from '../database/errors.js';
import { escapeLike } from '../database/sql.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { UserEntity } from './entities/user.entity.js';
import type { AssignableRole, CreateUserInput, ListUsersQuery, UpdateUserInput, UserResponse } from './users.schemas.js';

export const DEFAULT_ROLE = 'user';

/** A role's grants as rules; a grant whose permission did not load matches nothing but `*`. */
function grantsOf(role: RoleEntity): RuleInput[] {
  return (role.grants ?? []).map((g) => ({ permission: g.permission?.code ?? '', condition: g.condition, fields: g.fields }));
}

export function userResource(user: Pick<UserEntity, 'id' | 'email' | 'department' | 'status' | 'createdById'>) {
  return {
    id: user.id,
    email: user.email,
    department: user.department,
    status: user.status,
    createdById: user.createdById,
  };
}

export function toUserResponse(user: UserEntity, now = new Date()): UserResponse {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    department: user.department,
    status: user.status,
    roles: (user.roles ?? [])
      .map((r) => ({ id: r.id, name: r.name, level: r.level }))
      .sort((a, b) => b.level - a.level),
    locked: user.lockedUntil !== null && user.lockedUntil > now,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdById: user.createdById,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
    private readonly passwordHasher: PasswordHasher,
    private readonly sessions: SessionsService,
    private readonly replica: ReadReplica,
  ) {}

  private get users() {
    return this.dataSource.getRepository(UserEntity);
  }

  private get roles() {
    return this.dataSource.getRepository(RoleEntity);
  }

  async list(actor: AuthUser, query: ListUsersQuery): Promise<Page<UserResponse>> {
    const scope = await this.access.scope(actor, 'users:read');
    return this.replica.run(async (manager) => {
      const users = manager.getRepository(UserEntity);
      const qb = users.createQueryBuilder('u');
      this.access.applyScope(qb, 'u', 'users', scope);

      if (query.search) {
        const term = `%${escapeLike(query.search.toLowerCase())}%`;
        qb.andWhere(
          "(LOWER(u.email) LIKE :term ESCAPE '!' OR LOWER(u.firstName) LIKE :term ESCAPE '!' OR LOWER(u.lastName) LIKE :term ESCAPE '!')",
          { term },
        );
      }
      if (query.status) qb.andWhere('u.status = :status', { status: query.status });
      if (query.department) qb.andWhere('u.department = :department', { department: query.department });

      const [rows, total] = await qb
        .orderBy(`u.${query.sort}`, query.order === 'asc' ? 'ASC' : 'DESC')
        .addOrderBy('u.id', 'ASC')
        .skip((query.page - 1) * query.limit)
        .take(query.limit)
        .getManyAndCount();

      const withRoles = rows.length
        ? await users.find({ where: { id: In(rows.map((r) => r.id)) }, relations: { roles: true } })
        : [];
      const byId = new Map(withRoles.map((u) => [u.id, u]));
      return toPage(rows.map((r) => toUserResponse(byId.get(r.id) ?? r)), total, query);
    });
  }

  async assignableRoles(actor: AuthUser): Promise<AssignableRole[]> {
    const roles = await this.roles.find({ relations: { grants: { permission: true } } });
    return roles
      .filter((role) => role.level < actor.level && unassignableGrants(actor, grantsOf(role)).length === 0)
      .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name))
      .map((role) => ({ id: role.id, name: role.name, description: role.description, level: role.level }));
  }

  async get(actor: AuthUser, id: string): Promise<UserResponse> {
    return toUserResponse(await this.loadVisible(actor, id));
  }

  async create(actor: AuthUser, input: CreateUserInput): Promise<UserResponse> {
    if (passwordContainsIdentity(input.password, input.email, input.firstName, input.lastName)) {
      throw new ConflictException('The password must not contain the email or name');
    }
    const roles = await this.resolveAssignableRoles(actor, input.roleIds);
    const id = newId();
    await this.access.enforce(
      actor,
      'users:create',
      userResource({ id, email: input.email, department: input.department ?? null, status: input.status, createdById: actor.id }),
    );
    const passwordHash = await this.passwordHasher.hash(input.password);

    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(UserEntity).insert({
          id,
          email: input.email,
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          department: input.department ?? null,
          status: input.status,
          failedLoginCount: 0,
          lockedUntil: null,
          lastLoginAt: null,
          passwordChangedAt: new Date(),
          sessionsValidAfter: null,
          createdById: actor.id,
        });
        await this.replaceRoles(manager, id, [], roles);
        await this.audit.record(
          {
            action: 'users:create',
            outcome: 'success',
            actorId: actor.id,
            resourceType: 'users',
            resourceId: id,
            details: { email: input.email, roles: roles.map((r) => r.name) },
            targetLabel: personLabel(input),
            changes: {
              department: change(null, input.department ?? null),
              status: change(null, input.status),
              roles: change([], roles.map((r) => r.name)),
            },
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A user with this email already exists');
      throw error;
    }
    return this.get(actor, id);
  }

  async update(actor: AuthUser, id: string, input: UpdateUserInput): Promise<UserResponse> {
    const target = await this.loadVisible(actor, id);
    if (target.id !== actor.id) this.assertOutranks(actor, target);
    const decision = await this.access.enforce(actor, 'users:update', userResource(target), id);

    const changed = (Object.keys(input) as (keyof UpdateUserInput)[]).filter((key) => input[key] !== target[key]);
    const forbidden = decision.fields === null ? [] : changed.filter((key) => !decision.fields!.includes(key));
    if (forbidden.length > 0) {
      await this.audit.record({
        action: 'users:update',
        outcome: 'denied',
        actorId: actor.id,
        resourceType: 'users',
        resourceId: id,
        details: { forbiddenFields: forbidden },
      });
      throw new ForbiddenException(`You are not allowed to change: ${forbidden.join(', ')}`);
    }
    if (changed.length === 0) return toUserResponse(target);

    const after = { ...target, ...input };
    await this.access.enforce(actor, 'users:update', userResource(after), id);

    const changes = Object.fromEntries(changed.map((key) => [key, input[key]]));
    try {
      await this.dataSource.transaction(async (manager) => {
        await this.versionedUpdate(manager, target, changes);
        await this.audit.record(
          {
            action: 'users:update',
            outcome: 'success',
            actorId: actor.id,
            resourceType: 'users',
            resourceId: id,
            details: { changed: Object.fromEntries(changed.map((k) => [k, { from: target[k], to: input[k] }])) },
            targetLabel: personLabel(target),
            changes: diffFields(target as unknown as Record<string, unknown>, input as Record<string, unknown>, changed),
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A user with this email already exists');
      throw error;
    }
    return this.get(actor, id);
  }

  async updateStatus(actor: AuthUser, id: string, status: UserStatus): Promise<UserResponse> {
    const target = await this.loadManageable(actor, id, 'users:manage-status');
    if (target.status === status) return toUserResponse(target);
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, target, {
        status,
        ...(status === 'active' ? { failedLoginCount: 0, lockedUntil: null } : { sessionsValidAfter: new Date() }),
      });
      await this.audit.record(
        {
          action: 'users:manage-status',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          details: { from: target.status, to: status },
          targetLabel: personLabel(target),
          changes: { status: change(target.status, status) },
        },
        manager,
      );
    });
    if (status !== 'active') await this.sessions.revokeAll(id, 'suspended');
    return this.get(actor, id);
  }

  async unlock(actor: AuthUser, id: string): Promise<UserResponse> {
    const target = await this.loadManageable(actor, id, 'users:manage-status');
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, target, { failedLoginCount: 0, lockedUntil: null });
      await this.audit.record(
        {
          action: 'users:unlock',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          targetLabel: personLabel(target),
          changes: target.lockedUntil && target.lockedUntil > new Date() ? { signInLock: change('Locked', 'Unlocked') } : {},
        },
        manager,
      );
    });
    return this.get(actor, id);
  }

  async revokeSessions(actor: AuthUser, id: string): Promise<void> {
    const target = await this.loadManageable(actor, id, 'users:manage-status');
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, target, { sessionsValidAfter: new Date() });
      await this.audit.record(
        { action: 'users:revoke-sessions', outcome: 'success', actorId: actor.id, resourceType: 'users', resourceId: id, targetLabel: personLabel(target) },
        manager,
      );
    });
    await this.sessions.revokeAll(id, 'revoked_by_admin');
  }

  /** The sessions of a user the actor may read, with IP and approximate location. */
  async listSessions(actor: AuthUser, id: string, query: ListSessionsQuery): Promise<SessionList> {
    await this.loadVisible(actor, id);
    return this.sessions.list(id, { includeEnded: query.include === 'ended', cursor: query.cursor, limit: query.limit });
  }

  async revokeSession(actor: AuthUser, id: string, sessionId: string): Promise<void> {
    const target = await this.loadManageable(actor, id, 'users:revoke-sessions');
    const session = await this.sessions.terminateOne(id, sessionId, 'revoked_by_admin');
    if (!session) throw new NotFoundException('Session not found');
    await this.audit.record({
      action: 'users:revoke-session',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'users',
      resourceId: id,
      details: { sessionId, device: sessionLabel(session) },
      targetLabel: personLabel(target),
    });
  }

  async assignRoles(actor: AuthUser, id: string, roleIds: string[]): Promise<UserResponse> {
    const target = await this.loadManageable(actor, id, 'users:assign-roles');
    const roles = await this.resolveAssignableRoles(actor, roleIds, false);
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, target, { updatedAt: new Date() });
      await this.replaceRoles(manager, id, target.roles ?? [], roles);
      await this.audit.record(
        {
          action: 'users:assign-roles',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          details: { from: (target.roles ?? []).map((r) => r.name), to: roles.map((r) => r.name) },
          targetLabel: personLabel(target),
          changes: diffFields({ roles: (target.roles ?? []).map((r) => r.name) }, { roles: roles.map((r) => r.name) }),
        },
        manager,
      );
    });
    return this.get(actor, id);
  }

  async resetPassword(actor: AuthUser, id: string, newPassword: string): Promise<void> {
    const target = await this.loadManageable(actor, id, 'users:reset-password');
    if (passwordContainsIdentity(newPassword, target.email, target.firstName, target.lastName)) {
      throw new ConflictException('The password must not contain the email or name');
    }
    const passwordHash = await this.passwordHasher.hash(newPassword);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, target, {
        passwordHash,
        passwordChangedAt: now,
        sessionsValidAfter: now,
        failedLoginCount: 0,
        lockedUntil: null,
      });
      await this.audit.record(
        {
          action: 'users:reset-password',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          targetLabel: personLabel(target),
          changes: { password: change('previous', 'new') },
        },
        manager,
      );
    });
    await this.sessions.revokeAll(id, 'password_changed');
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const target = await this.loadManageable(actor, id, 'users:delete');
    await this.dataSource.transaction(async (manager) => {
      await this.replaceRoles(manager, id, target.roles ?? [], []);
      await this.versionedUpdate(manager, target, {
        email: `deleted+${id}@deleted.invalid`,
        status: 'suspended',
        phone: null,
        phoneVerifiedAt: null,
        sessionsValidAfter: new Date(),
        deletedAt: new Date(),
      });
      await this.audit.record(
        {
          action: 'users:delete',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: id,
          details: { email: target.email },
          targetLabel: personLabel(target),
          changes: { status: change(target.status, 'deleted') },
        },
        manager,
      );
    });
    await this.sessions.revokeAll(id, 'suspended');
  }

  /** 404 when the user does not exist or is outside the actor's read scope. */
  private async loadVisible(actor: AuthUser, id: string): Promise<UserEntity> {
    const user = await this.users.findOne({ where: { id }, relations: { roles: true } });
    if (!user || !(await this.access.decide(actor, 'users:read', userResource(user))).allowed) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  private async loadManageable(actor: AuthUser, id: string, action: Action): Promise<UserEntity> {
    if (id === actor.id) throw new ForbiddenException('You cannot perform this action on your own account');
    const target = await this.loadVisible(actor, id);
    this.assertOutranks(actor, target);
    await this.access.enforce(actor, action, userResource(target), id);
    return target;
  }

  private assertOutranks(actor: AuthUser, target: UserEntity): void {
    const targetLevel = Math.max(0, ...(target.roles ?? []).map((r) => r.level));
    if (targetLevel >= actor.level) {
      throw new ForbiddenException('You cannot manage a user whose role level is equal to or higher than yours');
    }
  }

  private async resolveAssignableRoles(actor: AuthUser, roleIds?: string[], useDefault = true): Promise<RoleEntity[]> {
    const relations = { grants: { permission: true } };
    if (!roleIds || roleIds.length === 0) {
      if (!useDefault) return [];
      const fallback = await this.roles.findOne({ where: { name: DEFAULT_ROLE }, relations });
      if (!fallback || fallback.level >= actor.level) return [];
      return unassignableGrants(actor, grantsOf(fallback)).length === 0 ? [fallback] : [];
    }
    const roles = await this.roles.find({ where: { id: In(roleIds) }, relations });
    if (roles.length !== roleIds.length) throw new NotFoundException('One or more roles do not exist');
    const tooHigh = roles.filter((role) => role.level >= actor.level);
    if (tooHigh.length > 0) {
      throw new ForbiddenException(`You cannot assign roles at or above your own level: ${tooHigh.map((r) => r.name).join(', ')}`);
    }
    for (const role of roles) assertCanAssign(actor, role.name, grantsOf(role));
    return roles;
  }

  private async replaceRoles(manager: EntityManager, userId: string, current: RoleEntity[], next: RoleEntity[]) {
    const currentIds = new Set(current.map((r) => r.id));
    const nextIds = new Set(next.map((r) => r.id));
    await manager
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(userId)
      .addAndRemove(
        next.filter((r) => !currentIds.has(r.id)).map((r) => r.id),
        current.filter((r) => !nextIds.has(r.id)).map((r) => r.id),
      );
  }

  /** Optimistic concurrency: the write only lands if nobody changed the row since it was read. */
  private async versionedUpdate(manager: EntityManager, target: UserEntity, changes: Partial<UserEntity>) {
    const result = await manager
      .createQueryBuilder()
      .update(UserEntity)
      .set(changes)
      .where('id = :id', { id: target.id })
      .andWhere('row_version = :version', { version: target.rowVersion })
      .execute();
    if (result.affected !== 1) {
      throw new ConflictException('The user was modified concurrently; reload it and try again');
    }
  }
}
