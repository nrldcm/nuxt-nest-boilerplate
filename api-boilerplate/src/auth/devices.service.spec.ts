import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../audit/audit.service.js';
import { DevicesService } from './devices.service.js';
import { UserDeviceEntity } from './entities/user-security.entities.js';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { fakeDb } from './identity-test-support.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { SessionsService } from './sessions/sessions.service.js';

const device = (overrides: Partial<UserDeviceEntity> = {}): UserDeviceEntity => ({
  id: 'd1',
  userId: 'u1',
  deviceIdHash: 'hash-1',
  label: 'Chrome on Windows',
  name: null,
  lastIp: '8.8.8.8',
  firstSeenAt: new Date('2026-01-01T00:00:00Z'),
  lastSeenAt: new Date('2026-01-02T00:00:00Z'),
  trustedUntil: null,
  revokedAt: null,
  blockedAt: null,
  ...overrides,
});

const DAY = 86_400_000;

function setup(rows: UserDeviceEntity[] = [device()], rememberDeviceDays = 7) {
  const db = fakeDb(UserDeviceEntity);
  const table = db.table(UserDeviceEntity);
  table.rows.push(...rows);
  const audit = { record: vi.fn(async (_entry: unknown) => undefined) };
  const sessions = { terminateDevice: vi.fn(async (_u: string, _h: string, _r: string) => 2) };
  const config = { get: () => 'p'.repeat(40) } as unknown as ConfigService;
  const sessionRows: Record<string, unknown>[] = [];
  const dataSource = { getRepository: (entity: unknown) => (entity === UserSessionEntity ? { find: async () => sessionRows } : db.dataSource.getRepository!(entity as never)) };
  const service = new DevicesService(dataSource as unknown as DataSource, audit as unknown as AuditService, sessions as unknown as SessionsService, { mfaPolicy: async () => ({ rememberDeviceDays }) } as unknown as SettingsService, config as never);
  return { service, table, audit, sessions, sessionRows };
}

describe('DevicesService.revoke', () => {
  it('untrusts the device, clears its name and ends its sessions', async () => {
    const { service, table, audit, sessions } = setup([device({ name: 'Work laptop', trustedUntil: new Date(Date.now() + 1e6) })]);
    await service.revoke('u1', 'd1');
    expect(table.rows[0]).toMatchObject({ trustedUntil: null, name: null, revokedAt: expect.any(Date) });
    expect(sessions.terminateDevice).toHaveBeenCalledWith('u1', 'hash-1', 'revoked_by_user');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:device-revoke', details: { deviceId: 'd1', label: 'Chrome on Windows', sessionsEnded: 2 } }));
  });

  it.each([
    ['an unknown device', 'nope', 'u1', device()],
    ['a device of someone else', 'd1', 'u2', device()],
    ['a device that was already revoked', 'd1', 'u1', device({ revokedAt: new Date() })],
  ])('answers 404 for %s and ends nothing', async (_, id, userId, row) => {
    const { service, sessions, audit } = setup([row]);
    await expect(service.revoke(userId, id)).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.terminateDevice).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('DevicesService.rename', () => {
  it('stores the name, audits the change and answers with the device', async () => {
    const { service, table, audit } = setup();
    const view = await service.rename('u1', 'd1', 'Work laptop', 'hash-1');
    expect(table.rows[0]!.name).toBe('Work laptop');
    expect(view).toMatchObject({ id: 'd1', name: 'Work laptop', label: 'Chrome on Windows', current: true });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth:device-rename', actorId: 'u1', resourceId: 'u1', details: { deviceId: 'd1', label: 'Chrome on Windows', from: null, to: 'Work laptop' } }),
    );
  });

  it('null takes the name away again', async () => {
    const { service, table, audit } = setup([device({ name: 'Old' })]);
    expect((await service.rename('u1', 'd1', null, null)).name).toBeNull();
    expect(table.rows[0]!.name).toBeNull();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ from: 'Old', to: null }) }));
  });

  it('reports whether the device is the one asking', async () => {
    const { service } = setup();
    expect((await service.rename('u1', 'd1', 'x', 'other')).current).toBe(false);
    expect((await service.rename('u1', 'd1', 'x', null)).current).toBe(false);
  });

  it.each([
    ['another user', 'd1', 'u2', device()],
    ['an unknown id', 'nope', 'u1', device()],
    ['a revoked device', 'd1', 'u1', device({ revokedAt: new Date() })],
  ])('answers 404 for %s without changing or auditing anything', async (_, id, userId, row) => {
    const { service, table, audit } = setup([row]);
    await expect(service.rename(userId, id, 'hijack', null)).rejects.toBeInstanceOf(NotFoundException);
    expect(table.rows[0]!.name).toBeNull();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('DevicesService.list', () => {
  it('shows the name next to the detected label and marks the current device', async () => {
    const { service, table } = setup([device({ name: 'Work laptop' })]);
    table.createQueryBuilder = () =>
      ({ where: () => ({ orderBy: () => ({ getMany: async () => table.rows }) }) }) as never;
    const [item] = await service.list('u1', 'hash-1');
    expect(item).toMatchObject({ id: 'd1', label: 'Chrome on Windows', name: 'Work laptop', current: true, trusted: false });
  });
});

describe('DevicesService trust', () => {
  const now = new Date('2026-03-01T00:00:00Z');
  const trustedFor = (days: number, overrides: Partial<UserDeviceEntity> = {}) => {
    const context = setup([device({ trustedUntil: new Date(now.getTime() + days * DAY), ...overrides })]);
    context.table.rows[0]!.deviceIdHash = context.service.hashDeviceId('device-1')!;
    return context;
  };

  it('holds until it runs out', async () => {
    expect(await trustedFor(7).service.isTrusted('u1', 'device-1', now)).toBe(true);
    expect(await trustedFor(0).service.isTrusted('u1', 'device-1', now)).toBe(false);
  });

  it('does not hold for another device, another user, a removed device or no device id', async () => {
    const { service } = trustedFor(3);
    expect(await service.isTrusted('u1', 'device-2', now)).toBe(false);
    expect(await service.isTrusted('u2', 'device-1', now)).toBe(false);
    expect(await service.isTrusted('u1', null, now)).toBe(false);
    expect(await trustedFor(3, { revokedAt: now }).service.isTrusted('u1', 'device-1', now)).toBe(false);
  });

  it('stops counting when the organization shortens or turns off the period', async () => {
    expect(await trustedFor(25).service.isTrusted('u1', 'device-1', now)).toBe(false);
    const { service, table } = setup([device({ trustedUntil: new Date(Date.now() + 25 * DAY) })]);
    table.onSelect = () => table.rows;
    expect(await service.list('u1', null)).toMatchObject([{ trusted: false, trustedUntil: null }]);
  });

  it('can be taken away without signing the device out', async () => {
    const { service, table, sessions, audit } = trustedFor(3);
    await service.untrust('u1', 'd1');
    expect(table.rows[0]).toMatchObject({ trustedUntil: null, revokedAt: null });
    expect(sessions.terminateDevice).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:device-untrust' }));
    await expect(service.untrust('u2', 'd1')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('DevicesService blocking', () => {
  it('blocks a device: trust and sessions end, and later sign-ins are refused', async () => {
    const { service, table, sessions, audit } = setup([device({ trustedUntil: new Date(Date.now() + DAY) })]);
    table.rows[0]!.deviceIdHash = service.hashDeviceId('device-1')!;
    expect(await service.isBlocked('u1', 'device-1')).toBe(false);
    await service.block('u1', 'd1', 'another-device');
    expect(table.rows[0]).toMatchObject({ blockedAt: expect.any(Date), trustedUntil: null, revokedAt: null });
    expect(sessions.terminateDevice).toHaveBeenCalledTimes(1);
    expect(await service.isBlocked('u1', 'device-1')).toBe(true);
    expect(await service.isBlocked('u2', 'device-1')).toBe(false);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:device-block' }));
  });

  it('refuses to block the device in use, or a device of someone else', async () => {
    const { service, sessions } = setup();
    await expect(service.block('u1', 'd1', 'hash-1')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.block('u2', 'd1', null)).rejects.toBeInstanceOf(NotFoundException);
    expect(sessions.terminateDevice).not.toHaveBeenCalled();
  });

  it('cannot be removed while blocked, which would lift the block', async () => {
    const { service, table } = setup([device({ blockedAt: new Date() })]);
    await expect(service.revoke('u1', 'd1')).rejects.toBeInstanceOf(ConflictException);
    await service.unblock('u1', 'd1');
    expect(table.rows[0]!.blockedAt).toBeNull();
    await expect(service.revoke('u1', 'd1')).resolves.toBeUndefined();
  });

  it('shows where and on what each device was last used', async () => {
    const { service, table, sessionRows } = setup();
    table.onSelect = () => table.rows;
    sessionRows.push({ deviceIdHash: 'hash-1', browser: 'Edge', os: 'Windows', deviceType: 'desktop', ipLast: '8.8.8.8', country: 'PH', region: 'Metro Manila', city: 'Makati' });
    expect(await service.list('u1', 'hash-1')).toMatchObject([{ browser: 'Edge', os: 'Windows', deviceType: 'desktop', current: true, location: { label: 'Makati, Metro Manila, Philippines' } }]);
    sessionRows.length = 0;
    expect(await service.list('u1', null)).toMatchObject([{ browser: 'Chrome', os: 'Windows', deviceType: 'other', location: null }]);
  });
});
