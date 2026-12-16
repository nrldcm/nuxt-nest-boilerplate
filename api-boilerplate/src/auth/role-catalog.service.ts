import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import type { Condition } from '../access-control/condition.js';
import type { Env } from '../config/env.js';
import { RoleEntity } from '../roles/entities/role.entity.js';

export interface CatalogRole {
  id: string;
  name: string;
  level: number;
  isSystem: boolean;
  grants: { permission: string; condition: Condition | null; fields: string[] | null }[];
}

/**
 * Roles with their grants, cached for POLICY_CACHE_TTL_MS like policies. Role writes in
 * this process invalidate it at once; other instances pick changes up within the TTL.
 */
@Injectable()
export class RoleCatalog {
  private readonly ttl: number;
  private cache?: { loadedAt: number; roles: Map<string, CatalogRole> };
  private loading?: { generation: number; promise: Promise<Map<string, CatalogRole>> };
  private generation = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    this.ttl = config.get('POLICY_CACHE_TTL_MS', { infer: true });
  }

  async roles(): Promise<Map<string, CatalogRole>> {
    if (this.cache && Date.now() - this.cache.loadedAt < this.ttl) return this.cache.roles;
    return this.reload();
  }

  /** Reloads unless a load started after the last invalidation is already running. */
  reload(): Promise<Map<string, CatalogRole>> {
    if (this.loading?.generation === this.generation) return this.loading.promise;
    const generation = this.generation;
    const promise = this.load(generation).finally(() => {
      if (this.loading?.promise === promise) this.loading = undefined;
    });
    this.loading = { generation, promise };
    return promise;
  }

  invalidate(): void {
    this.generation += 1;
    this.cache = undefined;
  }

  private async load(generation: number): Promise<Map<string, CatalogRole>> {
    const rows = await this.dataSource.getRepository(RoleEntity).find({ relations: { grants: { permission: true } } });
    const roles = new Map(
      rows.map((role) => [
        role.id,
        {
          id: role.id,
          name: role.name,
          level: role.level,
          isSystem: role.isSystem,
          grants: (role.grants ?? [])
            .filter((g) => g.permission)
            .map((g) => ({ permission: g.permission!.code, condition: g.condition, fields: g.fields })),
        },
      ]),
    );
    if (generation === this.generation) this.cache = { loadedAt: Date.now(), roles };
    return roles;
  }
}
