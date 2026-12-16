import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { change, flattenDiff, type FieldChanges } from '../audit/audit-changes.js';
import { featureLabel, onOff, settingsSectionLabel } from '../audit/audit-labels.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Env } from '../config/env.js';
import { isUniqueViolation } from '../database/errors.js';
import { AppSettingEntity } from './entities/app-setting.entity.js';
import { isFeatureKey } from './features.js';
import {
  DEFAULT_SETTINGS,
  contextPolicySchema,
  featuresSchema,
  maintenanceSchema,
  mfaPolicySchema,
  notificationSettingsSchema,
  retentionDaysSchema,
  retentionSettingsSchema,
  signupSettingsSchema,
  MFA_CONTEXTS,
  type AppSettings,
  type FeatureEntry,
  type MaintenanceSettings,
  type MfaContext,
  type SettingKey,
  type UpdateRetentionInput,
  type UpdateSettingsInput,
} from './settings.schemas.js';

const MAX_CACHE_MS = 10_000;

export interface MaintenanceState {
  active: boolean;
  message: string | null;
  endsAt: string | null;
  allowRoles: string[];
}

export interface FeatureState {
  enabled: boolean;
  message?: string | undefined;
  until?: string | null | undefined;
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Organization settings (`app_settings`): zod-validated on write and on read, cached for at most
 * 10 s (POLICY_CACHE_TTL_MS, capped) and invalidated at once on a write in this process.
 */
@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);
  private readonly ttl: number;
  /** The environment values: what retention is until someone sets it in Settings. */
  private readonly retentionDefaults: AppSettings['retention'];
  private cache?: { loadedAt: number; value: AppSettings };
  private loading?: { generation: number; promise: Promise<AppSettings> };
  private generation = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    config: ConfigService<Env, true>,
  ) {
    this.ttl = Math.min(config.get('POLICY_CACHE_TTL_MS', { infer: true }), MAX_CACHE_MS);
    const days = (value: unknown, fallback: number): number => (retentionDaysSchema.safeParse(value).success ? (value as number) : fallback);
    this.retentionDefaults = {
      auditTrailDays: days(config.get('AUDIT_TRAIL_RETENTION_DAYS', { infer: true }), DEFAULT_SETTINGS.retention.auditTrailDays),
      auditLogsDays: days(config.get('AUDIT_LOG_RETENTION_DAYS', { infer: true }), DEFAULT_SETTINGS.retention.auditLogsDays),
    };
  }

  get version(): number {
    return this.generation;
  }

  async all(): Promise<AppSettings> {
    if (this.cache && Date.now() - this.cache.loadedAt < this.ttl) return this.cache.value;
    if (this.loading?.generation === this.generation) return this.loading.promise;
    const generation = this.generation;
    const promise = this.load().then((value) => {
      if (generation === this.generation) this.cache = { loadedAt: Date.now(), value };
      return value;
    });
    this.loading = { generation, promise };
    try {
      return await promise;
    } finally {
      if (this.loading?.promise === promise) this.loading = undefined;
    }
  }

  async mfaPolicy() {
    return (await this.all()).security.mfa;
  }

  async signup() {
    return (await this.all()).signup;
  }

  async notifications() {
    return (await this.all()).notifications;
  }

  /** Days each kind of audit data is kept (0 keeps it forever). */
  async retention() {
    return (await this.all()).retention;
  }

  async featureState(key: string): Promise<FeatureState> {
    const entry = (await this.all()).features[key];
    return entry ? { enabled: entry.enabled, message: entry.message, until: entry.until } : { enabled: true };
  }

  async disabledFeatures(): Promise<Record<string, FeatureEntry>> {
    const features = (await this.all()).features;
    return Object.fromEntries(Object.entries(features).filter(([, entry]) => !entry.enabled));
  }

  async maintenance(now = new Date()): Promise<MaintenanceState> {
    const m = (await this.all()).maintenance;
    const started = m.startsAt !== null && new Date(m.startsAt) <= now;
    const notEnded = m.endsAt === null || now < new Date(m.endsAt);
    const scheduled = m.startsAt !== null && started && notEnded;
    const active = m.enabled || scheduled;
    return { active, message: active ? m.message : null, endsAt: active ? m.endsAt : null, allowRoles: m.allowRoles };
  }

  invalidate(): void {
    this.generation += 1;
    this.cache = undefined;
    this.loading = undefined;
  }

  async update(actor: Pick<AuthUser, 'id'>, patch: UpdateSettingsInput & { retention?: UpdateRetentionInput }): Promise<AppSettings> {
    const current = await this.readFresh();
    const next = this.merge(current, patch);
    const unknown = Object.keys(patch.features ?? {}).filter((key) => !isFeatureKey(key));
    if (unknown.length > 0) throw new BadRequestException(`Unknown feature keys: ${unknown.join(', ')}`);
    const parsed = this.validate(next);
    const changed = this.changedKeys(current, parsed);

    await this.dataSource.transaction(async (manager) => {
      for (const key of changed) await this.write(manager, key, this.valueOf(parsed, key), actor.id);
      for (const entry of this.auditEntries(current, parsed, changed)) {
        await this.audit.record({ ...entry, actorId: actor.id, resourceType: 'settings' }, manager);
      }
    });
    this.invalidate();
    return parsed;
  }

  private validate(settings: AppSettings): AppSettings {
    const parse = <T>(schema: { safeParse(v: unknown): { success: boolean; data?: T; error?: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown, prefix: string): T => {
      const result = schema.safeParse(value);
      if (!result.success) {
        const issue = result.error!.issues[0]!;
        throw new BadRequestException(`${prefix}${issue.path.length ? `.${issue.path.join('.')}` : ''}: ${issue.message}`);
      }
      return result.data as T;
    };
    return {
      security: { mfa: parse(mfaPolicySchema, settings.security.mfa, 'security.mfa') },
      signup: parse(signupSettingsSchema, settings.signup, 'signup'),
      notifications: parse(notificationSettingsSchema, settings.notifications, 'notifications'),
      features: parse(featuresSchema, settings.features, 'features'),
      maintenance: parse(maintenanceSchema, settings.maintenance, 'maintenance'),
      retention: parse(retentionSettingsSchema, settings.retention, 'retention'),
    };
  }

  private merge(current: AppSettings, patch: UpdateSettingsInput & { retention?: UpdateRetentionInput }): AppSettings {
    const next = structuredClone(current);
    const mfa = patch.security?.mfa;
    if (mfa) {
      if (mfa.rememberDeviceDays !== undefined) next.security.mfa.rememberDeviceDays = mfa.rememberDeviceDays;
      for (const context of MFA_CONTEXTS) {
        const change = mfa.contexts?.[context];
        if (change) next.security.mfa.contexts[context] = { ...next.security.mfa.contexts[context], ...stripUndefined(change) };
      }
    }
    if (patch.signup) next.signup = { ...next.signup, ...stripUndefined(patch.signup) };
    if (patch.notifications) next.notifications = { ...next.notifications, ...stripUndefined(patch.notifications) };
    if (patch.maintenance) next.maintenance = { ...next.maintenance, ...stripUndefined(patch.maintenance) };
    if (patch.features) next.features = { ...next.features, ...patch.features };
    if (patch.retention) next.retention = { ...next.retention, ...stripUndefined(patch.retention) };
    return next;
  }

  private changedKeys(before: AppSettings, after: AppSettings): SettingKey[] {
    const keys: SettingKey[] = ['security.mfa', 'signup', 'notifications', 'features', 'maintenance', 'retention'];
    return keys.filter((key) => JSON.stringify(this.valueOf(before, key)) !== JSON.stringify(this.valueOf(after, key)));
  }

  private valueOf(settings: AppSettings, key: SettingKey): unknown {
    return key === 'security.mfa' ? settings.security.mfa : settings[key];
  }

  private auditEntries(before: AppSettings, after: AppSettings, changed: SettingKey[]) {
    const entries: { action: string; outcome: 'success'; resourceId: string; details: Record<string, unknown>; targetLabel: string; changes: FieldChanges }[] = [];
    for (const key of changed) {
      if (key === 'features') {
        for (const feature of new Set([...Object.keys(before.features), ...Object.keys(after.features)])) {
          const from = before.features[feature];
          const to = after.features[feature];
          if (JSON.stringify(from) === JSON.stringify(to)) continue;
          entries.push({
            action: 'settings:feature-switch',
            outcome: 'success',
            resourceId: feature,
            details: { feature, from: from?.enabled ?? true, to: to?.enabled ?? true, message: to?.message ?? null, until: to?.until ?? null },
            targetLabel: featureLabel(feature),
            changes: this.featureChanges(from, to),
          });
        }
      } else {
        entries.push({
          action: key === 'maintenance' ? 'settings:maintenance' : 'settings:update',
          outcome: 'success',
          resourceId: key,
          details: { key, before: this.valueOf(before, key), after: this.valueOf(after, key) },
          targetLabel: settingsSectionLabel(key),
          changes: flattenDiff(this.valueOf(before, key), this.valueOf(after, key), key === 'security.mfa' ? 'mfa' : key),
        });
      }
    }
    return entries;
  }

  private featureChanges(from: FeatureEntry | undefined, to: FeatureEntry | undefined): FieldChanges {
    const result: FieldChanges = {};
    const wasOn = from?.enabled ?? true;
    const isOn = to?.enabled ?? true;
    if (wasOn !== isOn) result.enabled = change(onOff(wasOn), onOff(isOn));
    if ((from?.message ?? null) !== (to?.message ?? null)) result.message = change(from?.message ?? null, to?.message ?? null);
    if ((from?.until ?? null) !== (to?.until ?? null)) result.until = change(from?.until ?? null, to?.until ?? null);
    return result;
  }

  private async write(manager: EntityManager, key: SettingKey, value: unknown, actorId: string): Promise<void> {
    const repository = manager.getRepository(AppSettingEntity);
    const update = () => repository.update({ key }, { value: value as never, updatedById: actorId });
    if ((await update()).affected === 1) return;
    try {
      await repository.insert({ key, value: value as never, updatedById: actorId });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await update();
    }
  }

  private async readFresh(): Promise<AppSettings> {
    return this.load();
  }

  private async load(): Promise<AppSettings> {
    const rows = await this.dataSource.getRepository(AppSettingEntity).find();
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const defaults = structuredClone(DEFAULT_SETTINGS);
    defaults.retention = { ...this.retentionDefaults };
    const safe = <T>(key: string, parse: (value: unknown) => T, fallback: T): T => {
      const value = stored.get(key);
      if (value === undefined) return fallback;
      try {
        return parse(value);
      } catch (error) {
        this.logger.error(`Invalid stored setting "${key}", using the defaults: ${error instanceof Error ? error.message : error}`);
        return fallback;
      }
    };
    return {
      security: {
        mfa: safe(
          'security.mfa',
          (value) => {
            const raw = isPlain(value) ? value : {};
            const contexts = isPlain(raw.contexts) ? raw.contexts : {};
            const merged = {
              contexts: Object.fromEntries(
                MFA_CONTEXTS.map((c: MfaContext) => [c, contextPolicySchema.parse({ ...defaults.security.mfa.contexts[c], ...(isPlain(contexts[c]) ? contexts[c] : {}) })]),
              ),
              rememberDeviceDays: raw.rememberDeviceDays ?? defaults.security.mfa.rememberDeviceDays,
            };
            return mfaPolicySchema.parse(merged);
          },
          defaults.security.mfa,
        ),
      },
      signup: safe('signup', (v) => signupSettingsSchema.parse({ ...defaults.signup, ...(isPlain(v) ? v : {}) }), defaults.signup),
      notifications: safe(
        'notifications',
        (v) => notificationSettingsSchema.parse({ ...defaults.notifications, ...(isPlain(v) ? v : {}) }),
        defaults.notifications,
      ),
      features: safe('features', (v) => featuresSchema.parse(Object.fromEntries(Object.entries(isPlain(v) ? v : {}).filter(([k]) => isFeatureKey(k)))), defaults.features),
      maintenance: safe(
        'maintenance',
        (v) => maintenanceSchema.parse({ ...defaults.maintenance, ...(isPlain(v) ? v : {}) }) as MaintenanceSettings,
        defaults.maintenance,
      ),
      retention: safe('retention', (v) => retentionSettingsSchema.parse({ ...defaults.retention, ...(isPlain(v) ? v : {}) }), defaults.retention),
    };
  }
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
