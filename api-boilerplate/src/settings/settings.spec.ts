import { BadRequestException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import type { Env } from '../config/env.js';
import { FeatureDisabledException, FeatureGuard } from './feature.js';
import { isFeatureKey, registerFeatureKeys } from './features.js';
import { SettingsService } from './settings.service.js';
import { DEFAULT_SETTINGS } from './settings.schemas.js';

const actor = { id: 'admin' } as AuthUser;

function setup(stored: { key: string; value: unknown }[] = [], env: Record<string, unknown> = {}) {
  const rows = [...stored];
  const repository = {
    find: vi.fn(async () => rows.map((r) => ({ ...r }))),
    update: vi.fn(async (criteria: { key: string }, changes: { value: unknown }) => {
      const row = rows.find((r) => r.key === criteria.key);
      if (row) row.value = changes.value;
      return { affected: row ? 1 : 0 };
    }),
    insert: vi.fn(async (row: { key: string; value: unknown }) => void rows.push({ key: row.key, value: row.value })),
  };
  const manager = { getRepository: () => repository };
  const dataSource = { getRepository: () => repository, transaction: async (fn: (m: unknown) => Promise<void>) => fn(manager) };
  const audit = { record: vi.fn(async (_entry: Record<string, unknown>, _manager?: unknown) => undefined) };
  const service = new SettingsService(dataSource as unknown as DataSource, audit as unknown as AuditService, { get: (key: string) => (key in env ? env[key] : 10_000) } as unknown as ConfigService<Env, true>);
  return { service, rows, repository, audit };
}

describe('SettingsService', () => {
  it('serves the defaults when nothing is stored', async () => {
    const { service } = setup();
    expect(await service.all()).toEqual(DEFAULT_SETTINGS);
  });

  it('caches reads and invalidates on write', async () => {
    const { service, repository } = setup();
    await service.all();
    await service.all();
    expect(repository.find).toHaveBeenCalledTimes(1);
    await service.update(actor, { signup: { enabled: false } });
    expect((await service.all()).signup.enabled).toBe(false);
    expect(repository.find.mock.calls.length).toBeGreaterThan(1);
  });

  it('falls back to defaults for an invalid stored value instead of failing', async () => {
    const { service } = setup([{ key: 'signup', value: { enabled: 'yes' } }]);
    expect((await service.signup()).enabled).toBe(true);
  });

  it('loads settings saved while a transaction context existed, ignoring it, and drops it on the next save', async () => {
    const old = { contexts: { login: { required: false, allowedMethods: ['totp'] }, sensitive: { required: true, allowedMethods: ['totp'] }, transaction: { required: true, allowedMethods: ['sms'] } }, rememberDeviceDays: 7 };
    const { service, rows } = setup([{ key: 'security.mfa', value: old }]);
    const policy = await service.mfaPolicy();
    expect(Object.keys(policy.contexts)).toEqual(['login', 'sensitive']);
    expect(policy.contexts.sensitive).toEqual({ required: true, allowedMethods: ['totp'] });
    await service.update(actor, { security: { mfa: { rememberDeviceDays: 14 } } });
    const saved = rows.find((r) => r.key === 'security.mfa')!.value as { contexts: Record<string, unknown> };
    expect(Object.keys(saved.contexts)).toEqual(['login', 'sensitive']);
  });

  it('merges partial stored values over the defaults', async () => {
    const { service } = setup([{ key: 'security.mfa', value: { contexts: { login: { required: true, allowedMethods: ['totp'] } }, rememberDeviceDays: 7 } }]);
    const policy = await service.mfaPolicy();
    expect(policy.contexts.login).toEqual({ required: true, allowedMethods: ['totp'] });
    expect(policy.contexts.sensitive).toEqual(DEFAULT_SETTINGS.security.mfa.contexts.sensitive);
    expect(policy.rememberDeviceDays).toBe(7);
  });

  it('audits every changed key in the same transaction', async () => {
    const { service, audit } = setup();
    await service.update(actor, { signup: { requireApproval: false }, notifications: { sms: false } });
    const actions = audit.record.mock.calls.map(([entry]) => `${entry.action}:${entry.resourceId}`);
    expect(actions).toEqual(['settings:update:signup', 'settings:update:notifications']);
    expect(audit.record.mock.calls.every(([entry, manager]) => entry.actorId === 'admin' && manager !== undefined)).toBe(true);
  });

  it('writes nothing and audits nothing when nothing changed', async () => {
    const { service, repository, audit } = setup();
    await service.update(actor, { signup: { enabled: true } });
    expect(repository.insert).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('audits each feature switch and maintenance change separately', async () => {
    const { service, audit } = setup();
    await service.update(actor, { features: { 'mfa.sms': { enabled: false, message: 'Provider down' }, 'notifications.email': { enabled: false } }, maintenance: { enabled: true } });
    const entries = audit.record.mock.calls.map(([entry]) => entry);
    expect(entries.filter((e) => e.action === 'settings:feature-switch').map((e) => e.resourceId)).toEqual(['mfa.sms', 'notifications.email']);
    expect(entries.some((e) => e.action === 'settings:maintenance')).toBe(true);
    expect(entries.find((e) => e.resourceId === 'mfa.sms')?.details).toMatchObject({ from: true, to: false, message: 'Provider down' });
  });

  describe('retention', () => {
    it('defaults to a year for the audit trail and 90 days for logs', async () => {
      const { service } = setup();
      expect(await service.retention()).toEqual({ auditTrailDays: 365, auditLogsDays: 90 });
    });

    it('takes its defaults from the environment until Settings sets a value', async () => {
      const { service } = setup([], { AUDIT_TRAIL_RETENTION_DAYS: 730, AUDIT_LOG_RETENTION_DAYS: 0 });
      expect(await service.retention()).toEqual({ auditTrailDays: 730, auditLogsDays: 0 });
      const stored = setup([{ key: 'retention', value: { auditLogsDays: 180 } }], { AUDIT_TRAIL_RETENTION_DAYS: 730, AUDIT_LOG_RETENTION_DAYS: 0 });
      expect(await stored.service.retention()).toEqual({ auditTrailDays: 730, auditLogsDays: 180 });
    });

    it('ignores an environment value it would refuse', async () => {
      const { service } = setup([], { AUDIT_TRAIL_RETENTION_DAYS: 30 });
      expect((await service.retention()).auditTrailDays).toBe(365);
    });

    it.each([1, 30, 89, 3651, -1, 90.5])('refuses %s days', async (days) => {
      const { service, repository } = setup();
      await expect(service.update(actor, { retention: { auditTrailDays: days } })).rejects.toBeInstanceOf(BadRequestException);
      expect(repository.insert).not.toHaveBeenCalled();
    });

    it.each([0, 90, 365, 3650])('accepts %s days', async (days) => {
      const { service } = setup();
      await service.update(actor, { retention: { auditLogsDays: days } });
      expect((await service.retention()).auditLogsDays).toBe(days);
    });

    it('audits the change with before and after in plain words', async () => {
      const { service, audit } = setup();
      await service.update(actor, { retention: { auditTrailDays: 0, auditLogsDays: 180 } });
      const entry = audit.record.mock.calls[0]![0];
      expect(entry).toMatchObject({ action: 'settings:update', resourceType: 'settings', resourceId: 'retention', targetLabel: 'Data retention', actorId: 'admin' });
      expect(entry.changes).toEqual({ 'retention.auditTrailDays': { from: 365, to: 0 }, 'retention.auditLogsDays': { from: 90, to: 180 } });
    });

    it('changes one value and leaves the other', async () => {
      const { service } = setup();
      await service.update(actor, { retention: { auditTrailDays: 400 } });
      expect(await service.retention()).toEqual({ auditTrailDays: 400, auditLogsDays: 90 });
    });
  });

  it('records a feature switch with a plain name and On or Off', async () => {
    const { service, audit } = setup();
    await service.update(actor, { features: { 'auth.password': { enabled: false, message: 'Back soon' } } });
    const entry = audit.record.mock.calls[0]![0];
    expect(entry.targetLabel).toBe('Password sign-in');
    expect(entry.changes).toEqual({ enabled: { from: 'On', to: 'Off' }, message: { from: null, to: 'Back soon' } });
  });

  it('records a setting change leaf by leaf', async () => {
    const { service, audit } = setup();
    await service.update(actor, { signup: { requireApproval: false } });
    const entry = audit.record.mock.calls[0]![0];
    expect(entry.targetLabel).toBe('Sign-up settings');
    expect(entry.changes).toEqual({ 'signup.requireApproval': { from: true, to: false } });
  });

  it('rejects unknown feature keys', async () => {
    const { service } = setup();
    await expect(service.update(actor, { features: { 'nope.nothing': { enabled: false } } })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts feature keys registered by the app', async () => {
    registerFeatureKeys('payments.transfer');
    expect(isFeatureKey('payments.transfer')).toBe(true);
    const { service } = setup();
    await service.update(actor, { features: { 'payments.transfer': { enabled: false } } });
    expect((await service.featureState('payments.transfer')).enabled).toBe(false);
    expect((await service.disabledFeatures())['payments.transfer']).toBeDefined();
    expect(() => registerFeatureKeys('Bad Key')).toThrow();
  });

  it('computes the maintenance window from the schedule', async () => {
    const { service } = setup([{ key: 'maintenance', value: { enabled: false, message: 'Back soon', startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-01-01T02:00:00.000Z', allowRoles: ['super_admin'] } }]);
    expect((await service.maintenance(new Date('2025-12-31T23:59:00Z'))).active).toBe(false);
    expect(await service.maintenance(new Date('2026-01-01T01:00:00Z'))).toMatchObject({ active: true, message: 'Back soon' });
    expect((await service.maintenance(new Date('2026-01-01T02:00:00Z'))).active).toBe(false);
  });
});

describe('FeatureGuard', () => {
  const guardFor = (keys: string[], state: { enabled: boolean; message?: string; until?: string }) => {
    const reflector = { getAllAndMerge: () => keys } as unknown as Reflector;
    const settings = { featureState: vi.fn(async () => state) };
    return new FeatureGuard(reflector, settings as unknown as SettingsService);
  };
  const context = { getHandler: () => undefined, getClass: () => undefined } as unknown as ExecutionContext;

  it('lets the request through while the switch is on', async () => {
    await expect(guardFor(['mfa.sms'], { enabled: true }).canActivate(context)).resolves.toBe(true);
  });

  it('answers 503 feature_disabled with the message, the feature and Retry-After', async () => {
    const until = new Date(Date.now() + 90_000).toISOString();
    const error = await guardFor(['mfa.sms'], { enabled: false, message: 'SMS is down', until }).canActivate(context).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FeatureDisabledException);
    const exception = error as FeatureDisabledException;
    expect(exception.getStatus()).toBe(503);
    expect(exception.getResponse()).toMatchObject({ errorCode: 'feature_disabled', message: 'SMS is down', extra: { feature: 'mfa.sms', until }, headers: { 'Retry-After': expect.stringMatching(/^(8\d|9\d)$/) } });
  });

  it('omits Retry-After without an end time and uses a default message', () => {
    const exception = new FeatureDisabledException('mfa.sms');
    expect(exception.getResponse()).toMatchObject({ message: 'This feature is temporarily unavailable.', headers: {} });
  });
});
