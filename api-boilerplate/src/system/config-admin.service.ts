import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { In, type DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiException } from '../common/http/api-exception.js';
import { envSchema, type Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { API_SECRET_KEYS, bootState } from './boot-config.js';
import { ConfigCrypto } from './config-crypto.js';
import { candidateEnv, displayValue, normalizeValue, realEnv, validateOverrides, type Violation } from './config-env.js';
import { CONFIG_GROUPS, findKey, isSecretKey, registryFor, type ConfigKeyDefinition } from './config-registry.js';
import { ConfigValueEntity } from './entities/config-value.entity.js';
import { ConfigVersionEntity, type ConfigChange, type ConfigTarget } from './entities/config-version.entity.js';
import { ServiceInstanceEntity } from './entities/service-instance.entity.js';
import { RuntimeConfigService } from './runtime-config.service.js';
import { readStoredOverrides, sealAad, snapshotAad, type StoredOverrides } from './stored-config.js';
import type { ChangeConfigInput, ConfigVersionDto } from './system.schemas.js';

type Actor = Pick<AuthUser, 'id'>;
type Overrides = ReadonlyMap<string, string>;

interface CommitOptions {
  restoredFrom?: number;
  /** Skips four-eyes approval; used by a scheduled activity that was approved when it was scheduled. */
  preApproved?: boolean;
  scheduledActivityId?: string;
}

const STALE_SECONDS_FACTOR = 3;

@Injectable()
export class ConfigAdminService {
  private readonly crypto: ConfigCrypto;
  private readonly approvals: number;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly runtime: RuntimeConfigService,
    private readonly config: ConfigService<Env, true>,
  ) {
    this.crypto = new ConfigCrypto(config.get('CONFIG_MASTER_KEY', { infer: true })!);
    this.approvals = config.get('SYSTEM_CONFIG_APPROVALS', { infer: true });
  }

  get approvalsRequired(): number {
    return this.approvals;
  }

  async list(service: ConfigTarget) {
    const stored = await readStoredOverrides(this.dataSource, service, this.crypto);
    const rows = new Map(stored.rows.map((row) => [row.key, row]));
    const parsed = service === 'api' ? this.parse(candidateEnv(stored.values)) : null;
    const pending = await this.restartPendingKeys(service, stored);
    const real = realEnv();
    const items = registryFor(service).map((definition) => {
      const row = rows.get(definition.key);
      const secret = isSecretKey(definition);
      const raw = service === 'api' ? (candidateEnv(stored.values)[definition.key] ?? undefined) : stored.values.get(definition.key);
      const source = row ? ('override' as const) : service === 'api' && real[definition.key] ? ('env' as const) : ('default' as const);
      const hint = !secret ? null : row ? { fingerprint: row.fingerprint ?? '', last4: row.last4 } : definition.bootstrap || !raw ? null : this.crypto.hint(raw);
      const shown = secret ? null : ((parsed ? displayValue(parsed[definition.key as keyof Env]) : null) ?? raw ?? null);
      return {
        key: definition.key,
        service,
        group: definition.group,
        type: definition.type,
        reload: definition.reload,
        description: definition.description,
        bootstrap: definition.bootstrap,
        values: definition.values ? [...definition.values] : null,
        source,
        value: shown,
        isSet: secret ? !!raw : shown !== null,
        hint,
        overrideVersion: row?.version ?? null,
        restartRequired: definition.reload === 'restart' && pending.has(definition.key),
      };
    });
    const order = new Map(CONFIG_GROUPS.map((group, index) => [group, index]));
    items.sort((a, b) => (order.get(a.group) ?? 0) - (order.get(b.group) ?? 0) || a.key.localeCompare(b.key));
    return { service, version: await this.currentVersion(service), items };
  }

  async currentVersion(service: ConfigTarget, manager: EntityManager | DataSource = this.dataSource): Promise<number> {
    const row = await manager
      .getRepository(ConfigVersionEntity)
      .createQueryBuilder('v')
      .select('MAX(v.version)', 'max')
      .where('v.service = :service AND v.status = :status', { service, status: 'applied' })
      .getRawOne<{ max: number | string | null }>();
    return Number(row?.max ?? 0);
  }

  isApplied(service: ConfigTarget, version: number): Promise<boolean> {
    return this.dataSource.getRepository(ConfigVersionEntity).existsBy({ service, version, status: 'applied' });
  }

  async status(restart: { available: boolean; reason: string | null }, ipRestricted: boolean) {
    const [api, web, pending] = await Promise.all([
      this.currentVersion('api'),
      this.currentVersion('web'),
      this.dataSource.getRepository(ConfigVersionEntity).find({ where: { status: 'pending' }, order: { createdAt: 'ASC' } }),
    ]);
    return {
      approvals: this.approvals,
      ipRestricted,
      safeMode: bootState().safeMode,
      versions: { api, web },
      pending: pending.map((row) => ({ id: row.id, service: row.service, version: row.version })),
      restart,
    };
  }

  async change(actor: Actor, input: ChangeConfigInput): Promise<ConfigVersionDto> {
    const stored = await readStoredOverrides(this.dataSource, input.service, this.crypto);
    const next = new Map(stored.values);
    const problems: Violation[] = [];
    for (const change of input.changes) {
      const definition = findKey(input.service, change.key);
      if (!definition) {
        problems.push({ key: change.key, message: 'is not a configurable key' });
        continue;
      }
      if (definition.bootstrap) {
        problems.push({ key: change.key, message: 'is read from the real environment and cannot be changed here' });
        continue;
      }
      if (change.value === null) {
        next.delete(change.key);
        continue;
      }
      const normalized = normalizeValue(definition, change.value);
      if ('message' in normalized) problems.push({ key: change.key, message: normalized.message });
      else if (this.sameAsEffective(definition, normalized.value, stored, input.service)) continue;
      else next.set(change.key, normalized.value);
    }
    if (problems.length > 0) throw this.invalid(problems);
    return this.commit(actor, input.service, input.reason, stored, next, {});
  }

  async restore(actor: Actor, id: string, reason: string, options: Pick<CommitOptions, 'preApproved' | 'scheduledActivityId'> = {}): Promise<ConfigVersionDto> {
    const target = await this.version(id);
    if (target.status !== 'applied') throw new ApiException(409, 'config_not_restorable', 'Only a version that was applied can be restored');
    const stored = await readStoredOverrides(this.dataSource, target.service, this.crypto);
    const snapshot = this.openSnapshot(target);
    return this.commit(actor, target.service, reason, stored, snapshot, { ...options, restoredFrom: target.version });
  }

  async restoreVersionNumber(actor: Actor, service: ConfigTarget, version: number, reason: string, options: Pick<CommitOptions, 'preApproved' | 'scheduledActivityId'>): Promise<ConfigVersionDto> {
    const target = await this.dataSource.getRepository(ConfigVersionEntity).findOneBy({ service, version });
    if (!target) throw new ApiException(404, 'config_version_not_found', 'That configuration version does not exist');
    return this.restore(actor, target.id, reason, options);
  }

  async approve(actor: Actor, id: string): Promise<ConfigVersionDto> {
    const row = await this.version(id);
    if (row.status !== 'pending') throw new ApiException(409, 'config_not_pending', 'This change is not waiting for approval');
    if (row.createdById === actor.id) throw new ApiException(403, 'self_approval', 'You cannot approve your own change. Ask another developer.');
    const stored = await readStoredOverrides(this.dataSource, row.service, this.crypto);
    const proposed = this.openSnapshot(row);
    const changes = this.diff(row.service, stored.values, proposed);
    if (changes.length === 0 || JSON.stringify(changes) !== JSON.stringify(row.changes)) {
      throw new ApiException(409, 'config_stale', 'The configuration changed after this change was proposed. Propose it again.');
    }
    const violations = validateOverrides(row.service, proposed, API_SECRET_KEYS);
    if (violations.length > 0) throw this.invalid(violations);
    const now = new Date();
    await this.dataSource.transaction(async (manager) => {
      const claimed = await manager.getRepository(ConfigVersionEntity).update({ id, status: 'pending' }, { status: 'applied', approvedById: actor.id, appliedAt: now });
      if (claimed.affected !== 1) throw new ApiException(409, 'config_not_pending', 'This change is not waiting for approval');
      await this.supersedePending(manager, row.service, id);
      await this.writeValues(manager, row.service, row.changes, proposed, row.version);
      await this.audit.record(this.auditEntry('system:config-approve', actor, { ...row, status: 'applied' }, row.changes, {}), manager);
    });
    await this.runtime.refresh();
    return this.dto(await this.version(id));
  }

  async reject(actor: Actor, id: string, reason: string): Promise<ConfigVersionDto> {
    const row = await this.version(id);
    const result = await this.dataSource.getRepository(ConfigVersionEntity).update({ id, status: 'pending' }, { status: 'rejected' });
    if (result.affected !== 1) throw new ApiException(409, 'config_not_pending', 'This change is not waiting for approval');
    await this.audit.record(this.auditEntry('system:config-reject', actor, { ...row, status: 'rejected' }, row.changes, { rejectionReason: reason }));
    return this.dto(await this.version(id));
  }

  async versions(query: { service: ConfigTarget; status?: ConfigVersionEntity['status'] | undefined; before?: number | undefined; limit: number }) {
    const qb = this.dataSource.getRepository(ConfigVersionEntity).createQueryBuilder('v').where('v.service = :service', { service: query.service });
    if (query.status) qb.andWhere('v.status = :status', { status: query.status });
    if (query.before) qb.andWhere('v.version < :before', { before: query.before });
    const rows = await qb.orderBy('v.version', 'DESC').take(query.limit + 1).getMany();
    const page = rows.slice(0, query.limit);
    return { items: await this.dtos(page), nextBefore: rows.length > query.limit ? page[page.length - 1]!.version : null };
  }

  async get(id: string): Promise<ConfigVersionDto> {
    return this.dto(await this.version(id));
  }

  async diffFor(id: string, against: 'previous' | 'current') {
    const row = await this.version(id);
    if (against === 'previous') return { id: row.id, version: row.version, service: row.service, against, changes: row.changes };
    const stored = await readStoredOverrides(this.dataSource, row.service, this.crypto);
    return { id: row.id, version: row.version, service: row.service, against, changes: this.diff(row.service, stored.values, this.openSnapshot(row)) };
  }

  private async commit(actor: Actor, service: ConfigTarget, reason: string, stored: StoredOverrides, next: Overrides, options: CommitOptions): Promise<ConfigVersionDto> {
    const changes = this.diff(service, stored.values, next);
    if (changes.length === 0) throw new ApiException(400, 'no_changes', 'Nothing would change');
    const violations = validateOverrides(service, next, API_SECRET_KEYS);
    if (violations.length > 0) throw this.invalid(violations);

    const pending = this.approvals >= 2 && !options.preApproved;
    const id = newId();
    const now = new Date();
    let version = 0;
    try {
      await this.dataSource.transaction(async (manager) => {
        version = (await this.currentMaxVersion(manager, service)) + 1;
        await this.supersedePending(manager, service);
        await manager.getRepository(ConfigVersionEntity).insert({
          id,
          version,
          service,
          changes,
          reason,
          status: pending ? 'pending' : 'applied',
          createdById: actor.id,
          approvedById: null,
          appliedAt: pending ? null : now,
          restoredFromVersion: options.restoredFrom ?? null,
          snapshotEnc: this.crypto.seal(JSON.stringify(Object.fromEntries(next)), snapshotAad(service, version)),
        });
        if (!pending) await this.writeValues(manager, service, changes, next, version);
        const action = pending ? 'system:config-propose' : options.restoredFrom ? 'system:config-restore' : 'system:config-change';
        await this.audit.record(
          this.auditEntry(action, actor, { id, version, service, status: pending ? 'pending' : 'applied', reason }, changes, {
            ...(options.restoredFrom ? { restoredFromVersion: options.restoredFrom } : {}),
            ...(options.scheduledActivityId ? { scheduledActivityId: options.scheduledActivityId } : {}),
          }),
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException(409, 'config_conflict', 'Another change was saved at the same time. Reload and try again.');
      throw error;
    }
    if (!pending) await this.runtime.refresh();
    return this.dto(await this.version(id));
  }

  private async currentMaxVersion(manager: EntityManager, service: ConfigTarget): Promise<number> {
    const row = await manager
      .getRepository(ConfigVersionEntity)
      .createQueryBuilder('v')
      .select('MAX(v.version)', 'max')
      .where('v.service = :service', { service })
      .getRawOne<{ max: number | string | null }>();
    return Number(row?.max ?? 0);
  }

  private async supersedePending(manager: EntityManager, service: ConfigTarget, except?: string): Promise<void> {
    const repository = manager.getRepository(ConfigVersionEntity);
    const pending = await repository.find({ where: { service, status: 'pending' }, select: { id: true } });
    const ids = pending.map((row) => row.id).filter((id) => id !== except);
    if (ids.length > 0) await repository.update({ id: In(ids), status: 'pending' }, { status: 'superseded' });
  }

  private async writeValues(manager: EntityManager, service: ConfigTarget, changes: readonly ConfigChange[], next: Overrides, version: number): Promise<void> {
    const repository = manager.getRepository(ConfigValueEntity);
    for (const { key } of changes) {
      const value = next.get(key);
      if (value === undefined) {
        await repository.delete({ service, key });
        continue;
      }
      const secret = this.isSecret(service, key);
      const columns = {
        value: secret ? null : value,
        valueEnc: secret ? this.crypto.seal(value, sealAad(service, key)) : null,
        fingerprint: secret ? this.crypto.fingerprint(value) : null,
        last4: secret ? this.crypto.hint(value).last4 : null,
        version,
      };
      if ((await repository.update({ service, key }, columns)).affected === 1) continue;
      try {
        await repository.insert({ service, key, ...columns });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        await repository.update({ service, key }, columns);
      }
    }
  }

  private diff(service: ConfigTarget, before: Overrides, after: Overrides): ConfigChange[] {
    const keys = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key)).sort();
    const parsedBefore = service === 'api' ? this.parse(candidateEnv(before)) : null;
    const parsedAfter = service === 'api' ? this.parse(candidateEnv(after)) : null;
    const describe = (key: string, overrides: Overrides, parsed: Env | null): string | null => {
      if (this.isSecret(service, key)) {
        const raw = service === 'api' ? candidateEnv(overrides)[key] : overrides.get(key);
        return raw ? this.crypto.fingerprint(raw) : null;
      }
      const raw = service === 'api' ? candidateEnv(overrides)[key] : overrides.get(key);
      return (parsed ? displayValue(parsed[key as keyof Env]) : null) ?? raw ?? null;
    };
    return keys.map((key) => ({ key, secret: this.isSecret(service, key), from: describe(key, before, parsedBefore), to: describe(key, after, parsedAfter) }));
  }

  private isSecret(service: ConfigTarget, key: string): boolean {
    const definition = findKey(service, key);
    return definition ? isSecretKey(definition) : true;
  }

  private sameAsEffective(definition: ConfigKeyDefinition, value: string, stored: StoredOverrides, service: ConfigTarget): boolean {
    if (stored.values.has(definition.key)) return false;
    const effective = service === 'api' ? realEnv()[definition.key] : undefined;
    if (effective === undefined) return false;
    if (isSecretKey(definition)) return this.crypto.fingerprint(effective) === this.crypto.fingerprint(value);
    return effective === value;
  }

  private parse(candidate: NodeJS.ProcessEnv): Env | null {
    const result = envSchema.safeParse(candidate);
    return result.success ? result.data : null;
  }

  private invalid(violations: readonly Violation[]): ApiException {
    const keys = [...new Set(violations.map((violation) => violation.key).filter(Boolean))];
    return new ApiException(400, 'config_invalid', `These values are not valid: ${keys.join(', ') || 'configuration'}`, { extra: { violations } });
  }

  private openSnapshot(row: ConfigVersionEntity): Map<string, string> {
    return new Map(Object.entries(JSON.parse(this.crypto.open(row.snapshotEnc, snapshotAad(row.service, row.version))) as Record<string, string>));
  }

  private async version(id: string): Promise<ConfigVersionEntity> {
    const row = await this.dataSource.getRepository(ConfigVersionEntity).findOneBy({ id });
    if (!row) throw new ApiException(404, 'config_version_not_found', 'That configuration version does not exist');
    return row;
  }

  private auditEntry(action: string, actor: Actor, row: Pick<ConfigVersionEntity, 'id' | 'version' | 'service' | 'status' | 'reason'>, changes: readonly ConfigChange[], extra: Record<string, unknown>) {
    return {
      action,
      outcome: 'success' as const,
      actorId: actor.id,
      resourceType: 'system',
      resourceId: row.id,
      details: { service: row.service, version: row.version, status: row.status, reason: row.reason, changes, ...extra },
      targetLabel: row.service === 'web' ? 'Web app settings' : 'API settings',
      changes: Object.fromEntries(changes.map((c) => [c.key, { from: c.secret ? '[REDACTED]' : c.from, to: c.secret ? '[REDACTED]' : c.to }])),
    };
  }

  private async restartPendingKeys(service: ConfigTarget, stored: StoredOverrides): Promise<Set<string>> {
    const keys = new Set<string>();
    const staleAfter = new Date(Date.now() - STALE_SECONDS_FACTOR * this.config.get('SYSTEM_HEARTBEAT_MS', { infer: true }));
    const instances = await this.dataSource.getRepository(ServiceInstanceEntity).find({ where: { service, status: 'online' } });
    const live = instances.filter((instance) => instance.lastSeenAt > staleAfter);
    if (live.length > 0) {
      const oldest = Math.min(...live.map((instance) => instance.configVersion));
      const versions = await this.dataSource.getRepository(ConfigVersionEntity).find({ where: { service, status: 'applied' } });
      for (const row of versions.filter((candidate) => candidate.version > oldest)) for (const change of row.changes) keys.add(change.key);
    }
    if (service === 'api') {
      const applied = bootState().applied;
      for (const key of new Set([...stored.values.keys(), ...applied.keys()])) if (stored.values.get(key) !== applied.get(key)) keys.add(key);
    }
    return keys;
  }

  private async dtos(rows: readonly ConfigVersionEntity[]): Promise<ConfigVersionDto[]> {
    const ids = [...new Set(rows.flatMap((row) => [row.createdById, row.approvedById]).filter((id): id is string => !!id))];
    const users = ids.length > 0 ? await this.dataSource.getRepository(UserEntity).find({ where: { id: In(ids) }, select: { id: true, firstName: true, lastName: true } }) : [];
    const names = new Map(users.map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? 'Unknown user' } : null);
    return rows.map((row) => ({
      id: row.id,
      version: row.version,
      service: row.service,
      status: row.status,
      reason: row.reason,
      changes: row.changes,
      createdBy: person(row.createdById),
      approvedBy: person(row.approvedById),
      createdAt: row.createdAt.toISOString(),
      appliedAt: row.appliedAt?.toISOString() ?? null,
      restoredFromVersion: row.restoredFromVersion,
    }));
  }

  private async dto(row: ConfigVersionEntity): Promise<ConfigVersionDto> {
    return (await this.dtos([row]))[0]!;
  }
}
