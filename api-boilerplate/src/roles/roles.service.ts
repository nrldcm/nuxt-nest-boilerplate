import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import { assertCanDelegate, validateRule } from '../access-control/delegation.js';
import { describePermission, PERMISSION_CODES, type Action } from '../access-control/permissions.js';
import { change, diffFields } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import { SUPER_ADMIN_ROLE, type AuthUser } from '../auth/auth-user.js';
import { RoleCatalog } from '../auth/role-catalog.service.js';
import { newId } from '../database/columns.js';
import { isPermissionVisible } from '../system/console-permissions.js';
import { isUniqueViolation } from '../database/errors.js';
import { ReadReplica } from '../database/read-replica.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { PermissionEntity } from './entities/permission.entity.js';
import { RoleGrantEntity } from './entities/role-grant.entity.js';
import { RoleEntity } from './entities/role.entity.js';
import type { CreateRoleInput, GrantInput, RoleResponse, UpdateRoleInput } from './roles.schemas.js';

export function roleResource(role: Pick<RoleEntity, 'id' | 'name' | 'level' | 'isSystem'>) {
  return { id: role.id, name: role.name, level: role.level, isSystem: role.isSystem };
}

/** Grants in plain words, one line each, for the audit trail: permission ids never reach it. */
function grantLabels(grants: { permission?: string | null; condition?: unknown; fields?: string[] | null }[]): string[] {
  return grants
    .filter((g) => g.permission)
    .map((g) => `${describePermission(g.permission!)}${g.condition || g.fields ? ' (limited)' : ''}`)
    .sort();
}

function toRoleResponse(role: RoleEntity): RoleResponse {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    level: role.level,
    isSystem: role.isSystem,
    grants: (role.grants ?? [])
      .map((g) => ({ permission: g.permission?.code ?? '', condition: g.condition, fields: g.fields }))
      .sort((a, b) => a.permission.localeCompare(b.permission)),
    createdAt: role.createdAt.toISOString(),
    updatedAt: role.updatedAt.toISOString(),
  };
}

@Injectable()
export class RolesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
    private readonly replica: ReadReplica,
    private readonly catalog?: RoleCatalog,
  ) {}

  /** Runs a role write in a transaction and drops the cached grants, also when it fails. */
  private async write<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } finally {
      this.catalog?.invalidate();
    }
  }

  private get roles() {
    return this.dataSource.getRepository(RoleEntity);
  }

  permissions() {
    return PERMISSION_CODES.filter((code) => isPermissionVisible(code)).map((code) => ({ code, description: describePermission(code) }));
  }

  async list(actor: AuthUser): Promise<RoleResponse[]> {
    const scope = await this.access.scope(actor, 'roles:read');
    return this.replica.run(async (manager) => {
      const roles = manager.getRepository(RoleEntity);
      const qb = roles.createQueryBuilder('r');
      this.access.applyScope(qb, 'r', 'roles', scope);
      const ids = (await qb.select('r.id', 'id').getRawMany<{ id: string }>()).map((row) => row.id);
      if (ids.length === 0) return [];
      const found = await roles.find({
        where: { id: In(ids) },
        relations: { grants: { permission: true } },
        order: { level: 'DESC', name: 'ASC' },
      });
      return found.map(toRoleResponse);
    });
  }

  async get(actor: AuthUser, id: string): Promise<RoleResponse> {
    return toRoleResponse(await this.loadVisible(actor, id));
  }

  async create(actor: AuthUser, input: CreateRoleInput): Promise<RoleResponse> {
    if (input.name === SUPER_ADMIN_ROLE) throw new ConflictException('This role name is reserved');
    this.assertLevelBelowActor(actor, input.level);
    this.checkGrants(actor, input.grants);
    const id = newId();
    await this.access.enforce(actor, 'roles:create', roleResource({ id, name: input.name, level: input.level, isSystem: false }));

    try {
      await this.write(async (manager) => {
        await manager.getRepository(RoleEntity).insert({
          id,
          name: input.name,
          description: input.description ?? null,
          level: input.level,
          isSystem: false,
        });
        await this.writeGrants(manager, id, input.grants);
        await this.audit.record(
          {
            action: 'roles:create',
            outcome: 'success',
            actorId: actor.id,
            resourceType: 'roles',
            resourceId: id,
            details: { name: input.name, level: input.level, grants: input.grants },
            targetLabel: input.name,
            changes: {
              level: change(null, input.level),
              description: change(null, input.description ?? null),
              permissions: change([], grantLabels(input.grants)),
            },
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A role with this name already exists');
      throw error;
    }
    return this.get(actor, id);
  }

  async update(actor: AuthUser, id: string, input: UpdateRoleInput): Promise<RoleResponse> {
    const role = await this.loadMutable(actor, id, 'roles:update');
    if (input.level !== undefined) this.assertLevelBelowActor(actor, input.level);
    await this.write(async (manager) => {
      await this.versionedUpdate(manager, role, input);
      await this.audit.record(
        {
          action: 'roles:update',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'roles',
          resourceId: id,
          details: input,
          targetLabel: role.name,
          changes: diffFields(role as unknown as Record<string, unknown>, input as Record<string, unknown>),
        },
        manager,
      );
    });
    return this.get(actor, id);
  }

  async replaceGrants(actor: AuthUser, id: string, grants: GrantInput[]): Promise<RoleResponse> {
    const role = await this.loadMutable(actor, id, 'roles:update');
    this.checkGrants(actor, grants);
    await this.write(async (manager) => {
      await this.versionedUpdate(manager, role, { updatedAt: new Date() });
      await manager.getRepository(RoleGrantEntity).delete({ roleId: id });
      await this.writeGrants(manager, id, grants);
      await this.audit.record(
        {
          action: 'roles:update-grants',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'roles',
          resourceId: id,
          details: {
            from: (role.grants ?? []).map((g) => ({ permission: g.permission?.code, condition: g.condition, fields: g.fields })),
            to: grants,
          },
          targetLabel: role.name,
          changes: {
            permissions: change(
              grantLabels((role.grants ?? []).map((g) => ({ permission: g.permission?.code, condition: g.condition, fields: g.fields }))),
              grantLabels(grants),
            ),
          },
        },
        manager,
      );
    });
    return this.get(actor, id);
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const role = await this.loadMutable(actor, id, 'roles:delete');
    const assigned = await this.dataSource
      .getRepository(UserEntity)
      .createQueryBuilder('u')
      .innerJoin('u.roles', 'r', 'r.id = :id', { id })
      .getCount();
    if (assigned > 0) throw new ConflictException(`The role is still assigned to ${assigned} user(s)`);
    await this.write(async (manager) => {
      await manager.getRepository(RoleEntity).delete({ id });
      await this.audit.record(
        { action: 'roles:delete', outcome: 'success', actorId: actor.id, resourceType: 'roles', resourceId: id, details: { name: role.name }, targetLabel: role.name },
        manager,
      );
    });
  }

  private async loadVisible(actor: AuthUser, id: string): Promise<RoleEntity> {
    const role = await this.roles.findOne({ where: { id }, relations: { grants: { permission: true } } });
    if (!role || !(await this.access.decide(actor, 'roles:read', roleResource(role))).allowed) {
      throw new NotFoundException('Role not found');
    }
    return role;
  }

  private async loadMutable(actor: AuthUser, id: string, action: Action): Promise<RoleEntity> {
    const role = await this.loadVisible(actor, id);
    if (role.isSystem) throw new ForbiddenException('Built-in roles cannot be changed');
    this.assertLevelBelowActor(actor, role.level);
    await this.access.enforce(actor, action, roleResource(role), id);
    return role;
  }

  private assertLevelBelowActor(actor: AuthUser, level: number): void {
    if (level >= actor.level) throw new ForbiddenException('Role levels must stay below your own level');
  }

  private checkGrants(actor: AuthUser, grants: GrantInput[]): void {
    grants.forEach((grant, i) => validateRule(grant, `grants[${i}]`));
    assertCanDelegate(actor, grants.map((g) => g.permission));
  }

  private async writeGrants(manager: EntityManager, roleId: string, grants: GrantInput[]): Promise<void> {
    if (grants.length === 0) return;
    const permissionIds = await this.permissionIds(manager, grants.map((g) => g.permission));
    await manager.getRepository(RoleGrantEntity).insert(
      grants.map((grant) => ({
        id: newId(),
        roleId,
        permissionId: permissionIds.get(grant.permission)!,
        condition: grant.condition ?? null,
        fields: grant.fields ?? null,
      })),
    );
  }

  private async permissionIds(manager: EntityManager, codes: string[]): Promise<Map<string, string>> {
    const repository = manager.getRepository(PermissionEntity);
    const existing = await repository.findBy({ code: In(codes) });
    const missing = codes.filter((code) => !existing.some((p) => p.code === code));
    if (missing.length > 0) {
      const created = missing.map((code) => ({ id: newId(), code, description: describePermission(code) }));
      // Copies: on MySQL, TypeORM writes re-read values back onto bulk-inserted objects by position.
      await repository.insert(created.map((row) => ({ ...row })));
      existing.push(...(created as PermissionEntity[]));
    }
    return new Map(existing.map((p) => [p.code, p.id]));
  }

  private async versionedUpdate(manager: EntityManager, role: RoleEntity, changes: Partial<RoleEntity>) {
    const result = await manager
      .createQueryBuilder()
      .update(RoleEntity)
      .set(changes)
      .where('id = :id', { id: role.id })
      .andWhere('row_version = :version', { version: role.rowVersion })
      .execute();
    if (result.affected !== 1) throw new ConflictException('The role was modified concurrently; reload it and try again');
  }
}
