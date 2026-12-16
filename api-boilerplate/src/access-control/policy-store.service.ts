import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { Env } from '../config/env.js';
import { PolicyEntity } from '../policies/entities/policy.entity.js';
import type { PolicyEffect } from './attributes.js';
import { validateCondition, type Condition } from './condition.js';
import { isPermissionCode, resourceTypesOf } from './permissions.js';

export interface CompiledPolicy {
  id: string;
  name: string;
  effect: PolicyEffect;
  actions: string[];
  condition: Condition | null;
  fields: string[] | null;
  valid: boolean;
}

/**
 * Enabled policies, cached for POLICY_CACHE_TTL_MS. Writes through the API invalidate
 * the local cache at once; other instances pick changes up within the TTL.
 */
@Injectable()
export class PolicyStore {
  private readonly logger = new Logger(PolicyStore.name);
  private readonly ttl: number;
  private cache?: { loadedAt: number; policies: CompiledPolicy[] };
  private loading?: Promise<CompiledPolicy[]>;

  constructor(
    @InjectRepository(PolicyEntity) private readonly repository: Repository<PolicyEntity>,
    config: ConfigService<Env, true>,
  ) {
    this.ttl = config.get('POLICY_CACHE_TTL_MS', { infer: true });
  }

  async active(): Promise<CompiledPolicy[]> {
    if (this.cache && Date.now() - this.cache.loadedAt < this.ttl) return this.cache.policies;
    this.loading ??= this.load().finally(() => (this.loading = undefined));
    return this.loading;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  private async load(): Promise<CompiledPolicy[]> {
    const rows = await this.repository.findBy({ enabled: true });
    const policies = rows.map((row) => this.compile(row));
    this.cache = { loadedAt: Date.now(), policies };
    return policies;
  }

  private compile(row: PolicyEntity): CompiledPolicy {
    const actions = Array.isArray(row.actions) ? row.actions : [];
    const problems = [
      ...(actions.length === 0 || actions.some((a) => !isPermissionCode(a)) ? ['invalid actions'] : []),
      ...(row.condition ? validateCondition(row.condition, resourceTypesOf(actions)) : []),
    ];
    if (problems.length > 0) {
      this.logger.error(`Policy "${row.name}" is invalid and fails closed: ${problems.join('; ')}`);
    }
    return {
      id: row.id,
      name: row.name,
      effect: row.effect,
      actions,
      condition: row.condition,
      fields: row.fields,
      valid: problems.length === 0,
    };
  }
}
