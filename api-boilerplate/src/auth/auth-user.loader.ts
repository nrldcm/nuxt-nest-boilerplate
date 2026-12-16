import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { UserEntity } from '../users/entities/user.entity.js';
import { SUPER_ADMIN_ROLE, type AuthUser } from './auth-user.js';
import { RoleCatalog, type CatalogRole } from './role-catalog.service.js';

export interface LoadedUser {
  user: AuthUser;
  sessionsValidAfter: Date | null;
}

/**
 * Builds the signed-in user for every request. The user row and its role ids are read
 * each time (one indexed query), so suspension, deletion, session revocation and role
 * assignment apply immediately; role grants come from the cached RoleCatalog.
 */
@Injectable()
export class AuthUserLoader {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly catalog: RoleCatalog,
  ) {}

  async load(id: string, mfa = false): Promise<LoadedUser | null> {
    const entity = await this.dataSource
      .getRepository(UserEntity)
      .createQueryBuilder('u')
      .leftJoin('u.roles', 'r')
      .select(['u.id', 'u.email', 'u.firstName', 'u.lastName', 'u.department', 'u.status', 'u.sessionsValidAfter', 'r.id'])
      .where('u.id = :id', { id })
      .getOne();
    if (!entity) return null;

    const roleIds = (entity.roles ?? []).map((r) => r.id);
    let catalog = await this.catalog.roles();
    if (roleIds.some((roleId) => !catalog.has(roleId))) catalog = await this.catalog.reload();
    const roles = roleIds.map((roleId) => catalog.get(roleId)).filter((r): r is CatalogRole => r !== undefined);

    return {
      sessionsValidAfter: entity.sessionsValidAfter,
      user: {
        id: entity.id,
        email: entity.email,
        firstName: entity.firstName,
        lastName: entity.lastName,
        department: entity.department,
        status: entity.status,
        roles: roles.map((r) => ({ id: r.id, name: r.name, level: r.level })),
        level: Math.max(0, ...roles.map((r) => r.level)),
        isSuperAdmin: roles.some((r) => r.isSystem && r.name === SUPER_ADMIN_ROLE),
        grants: roles.flatMap((role) => role.grants.map((g) => ({ ...g, role: role.name }))),
        mfa,
      },
    };
  }
}
