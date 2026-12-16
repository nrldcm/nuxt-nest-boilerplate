import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { In, type DataSource } from 'typeorm';
import { change, type FieldChanges } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import { hmacHex } from '../common/crypto/secrets.js';
import { parseUserAgent } from '../common/user-agent.js';
import type { Env } from '../config/env.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { SettingsService } from '../settings/settings.service.js';
import { UserDeviceEntity } from './entities/user-security.entities.js';
import type { DeviceInfo } from './identity-ports.js';
import { UserSessionEntity } from './entities/user-session.entity.js';
import { locationOf } from './sessions/session-view.js';
import { SessionsService } from './sessions/sessions.service.js';

export interface RecordedDevice {
  isNew: boolean;
  label: string;
  trusted: boolean;
  deviceIdHash: string | null;
}

const DAY_MS = 86_400_000;
const MAX_SESSIONS_READ = 500;

/** Known devices: only a keyed hash of the X-Device-Id is stored. */
@Injectable()
export class DevicesService {
  private readonly pepper: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
    private readonly settings: SettingsService,
    config: ConfigService<Env, true>,
  ) {
    this.pepper = config.get('OTP_PEPPER', { infer: true });
  }

  private get devices() {
    return this.dataSource.getRepository(UserDeviceEntity);
  }

  hashDeviceId(deviceId: string | null | undefined): string | null {
    return deviceId ? hmacHex(this.pepper, 'device', deviceId) : null;
  }

  /** Whether this device may skip the second factor at login (remember-device). */
  async isTrusted(userId: string, deviceId: string | null, now = new Date()): Promise<boolean> {
    const hash = this.hashDeviceId(deviceId);
    if (!hash) return false;
    const row = await this.devices.findOneBy({ userId, deviceIdHash: hash });
    return !!row && !row.revokedAt && this.trustHolds(row.trustedUntil, await this.trustDays(), now);
  }

  private async trustDays(): Promise<number> {
    return (await this.settings.mfaPolicy()).rememberDeviceDays;
  }

  /** Trust that has more time left than the organization now allows was given under a looser setting, and no longer counts. */
  private trustHolds(trustedUntil: Date | null, maxDays: number, now: Date): boolean {
    return trustedUntil !== null && trustedUntil > now && trustedUntil.getTime() - now.getTime() <= maxDays * DAY_MS;
  }

  /** Takes the trust away; the device stays signed in, and its next sign-in asks for a code again. */
  async untrust(userId: string, id: string): Promise<void> {
    const device = await this.owned(userId, id);
    if (!device.trustedUntil) return;
    await this.devices.update({ id, userId }, { trustedUntil: null });
    await this.record('auth:device-untrust', userId, device, {}, { trust: change('Trusted', 'Not trusted') });
  }

  /** Whether the user blocked this device. It is checked after the password, so a stranger learns nothing from the answer. */
  async isBlocked(userId: string, deviceId: string | null): Promise<boolean> {
    const hash = this.hashDeviceId(deviceId);
    if (!hash) return false;
    const row = await this.devices.findOneBy({ userId, deviceIdHash: hash });
    return !!row?.blockedAt;
  }

  /** Devices the user may skip the sign-in code on right now (trust that is still valid under the organization's limit). */
  async trustedHashes(userId: string, now = new Date()): Promise<Set<string>> {
    const rows = await this.devices
      .createQueryBuilder('d')
      .where('d.userId = :userId AND d.revokedAt IS NULL AND d.blockedAt IS NULL AND d.trustedUntil > :now', { userId, now })
      .getMany();
    const maxDays = await this.trustDays();
    return new Set(rows.filter((d) => this.trustHolds(d.trustedUntil, maxDays, now)).map((d) => d.deviceIdHash));
  }

  /** Refuses every later sign-in from the device and ends its sessions now. `extra` goes into the audit entry. */
  async block(userId: string, id: string, currentDeviceHash: string | null, extra: Record<string, unknown> = {}): Promise<void> {
    const device = await this.owned(userId, id);
    if (currentDeviceHash !== null && device.deviceIdHash === currentDeviceHash) throw new ConflictException('You are using this device. Block it from another one');
    if (device.blockedAt) return;
    await this.devices.update({ id, userId }, { blockedAt: new Date(), trustedUntil: null });
    const sessionsEnded = await this.sessions.terminateDevice(userId, device.deviceIdHash, 'revoked_by_user');
    await this.record('auth:device-block', userId, device, { sessionsEnded, ...extra }, { access: change('Allowed', 'Blocked') });
  }

  /**
   * Blocks the device behind a sign-in request that was never completed, so it may have no row yet: the row is
   * created first (a device that was removed earlier comes back as a normal row), then the usual block runs.
   */
  async blockByHash(userId: string, target: { deviceIdHash: string; userAgent: string | null; ip: string | null }, currentDeviceHash: string | null, extra: Record<string, unknown> = {}): Promise<void> {
    const now = new Date();
    let row = await this.devices.findOneBy({ userId, deviceIdHash: target.deviceIdHash });
    if (!row) {
      try {
        await this.devices.insert({ id: newId(), userId, deviceIdHash: target.deviceIdHash, label: parseUserAgent(target.userAgent).label, name: null, lastIp: target.ip, firstSeenAt: now, lastSeenAt: now, trustedUntil: null, revokedAt: null, blockedAt: null });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      row = await this.devices.findOneByOrFail({ userId, deviceIdHash: target.deviceIdHash });
    } else if (row.revokedAt) {
      await this.devices.update({ id: row.id }, { revokedAt: null, name: null });
    }
    await this.block(userId, row.id, currentDeviceHash, extra);
  }

  async unblock(userId: string, id: string): Promise<void> {
    const device = await this.owned(userId, id);
    if (!device.blockedAt) return;
    await this.devices.update({ id, userId }, { blockedAt: null });
    await this.record('auth:device-unblock', userId, device, {}, { access: change('Blocked', 'Allowed') });
  }

  private async owned(userId: string, id: string): Promise<UserDeviceEntity> {
    const device = await this.devices.findOneBy({ id, userId });
    if (!device || device.revokedAt) throw new NotFoundException('Device not found');
    return device;
  }

  private async record(action: string, userId: string, device: UserDeviceEntity, details: Record<string, unknown> = {}, changes?: FieldChanges): Promise<void> {
    await this.audit.record({
      action,
      targetLabel: device.name ?? device.label,
      ...(changes ? { changes } : {}),
      outcome: 'success',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { deviceId: device.id, label: device.name ?? device.label, ...details },
    });
  }

  /** Records a successful sign-in. A device that is unknown, or was revoked, counts as new. */
  async recordLogin(userId: string, device: DeviceInfo, options: { trustDays?: number } = {}): Promise<RecordedDevice> {
    const hash = this.hashDeviceId(device.deviceId);
    if (!hash) return { isNew: false, label: parseUserAgent(device.userAgent).label, trusted: false, deviceIdHash: null };
    const now = new Date();
    const label = parseUserAgent(device.userAgent).label;
    const trustedUntil = options.trustDays && options.trustDays > 0 ? new Date(now.getTime() + options.trustDays * DAY_MS) : null;
    const existing = await this.devices.findOneBy({ userId, deviceIdHash: hash });
    if (existing && !existing.revokedAt) {
      await this.devices.update({ id: existing.id }, { lastSeenAt: now, lastIp: device.ip, label, ...(trustedUntil ? { trustedUntil } : {}) });
      return { isNew: false, label, trusted: !!(trustedUntil ?? existing.trustedUntil), deviceIdHash: hash };
    }
    if (existing) {
      await this.devices.update({ id: existing.id }, { revokedAt: null, trustedUntil, lastSeenAt: now, lastIp: device.ip, label });
    } else {
      await this.devices.insert({ id: newId(), userId, deviceIdHash: hash, label, name: null, lastIp: device.ip, firstSeenAt: now, lastSeenAt: now, trustedUntil, revokedAt: null, blockedAt: null });
    }
    return { isNew: true, label, trusted: trustedUntil !== null, deviceIdHash: hash };
  }

  async list(userId: string, currentDeviceHash: string | null) {
    const rows = await this.devices
      .createQueryBuilder('d')
      .where('d.userId = :userId AND d.revokedAt IS NULL', { userId })
      .orderBy('d.lastSeenAt', 'DESC')
      .getMany();
    const now = new Date();
    const maxDays = await this.trustDays();
    const latest = await this.latestSessions(userId, rows.map((d) => d.deviceIdHash));
    return rows.map((d) => this.toView(d, currentDeviceHash, maxDays, now, latest.get(d.deviceIdHash)));
  }

  /** The last session of each device: where it was used, and on what. */
  private async latestSessions(userId: string, hashes: string[]): Promise<Map<string, UserSessionEntity>> {
    const latest = new Map<string, UserSessionEntity>();
    if (hashes.length === 0) return latest;
    const sessions = await this.dataSource.getRepository(UserSessionEntity).find({
      select: { id: true, deviceIdHash: true, browser: true, os: true, deviceType: true, ipLast: true, country: true, region: true, city: true, lastSeenAt: true },
      where: { userId, deviceIdHash: In(hashes) },
      order: { lastSeenAt: 'DESC' },
      take: MAX_SESSIONS_READ,
    });
    for (const session of sessions) if (session.deviceIdHash && !latest.has(session.deviceIdHash)) latest.set(session.deviceIdHash, session);
    return latest;
  }

  /** Gives a device a name of the user's choice, or takes it away again with `null`. */
  async rename(userId: string, id: string, name: string | null, currentDeviceHash: string | null) {
    const device = await this.devices.findOneBy({ id, userId });
    if (!device || device.revokedAt) throw new NotFoundException('Device not found');
    await this.devices.update({ id, userId }, { name });
    await this.audit.record({
      action: 'auth:device-rename',
      outcome: 'success',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { deviceId: id, label: device.label, from: device.name, to: name },
      targetLabel: device.label,
      changes: { deviceName: change(device.name, name) },
    });
    const latest = await this.latestSessions(userId, [device.deviceIdHash]);
    return this.toView(Object.assign(new UserDeviceEntity(), device, { name }), currentDeviceHash, await this.trustDays(), new Date(), latest.get(device.deviceIdHash));
  }

  private toView(d: UserDeviceEntity, currentDeviceHash: string | null, maxDays: number, now: Date, session?: UserSessionEntity) {
    const [browser, os] = d.label.split(' on ');
    const trusted = this.trustHolds(d.trustedUntil, maxDays, now);
    return {
      id: d.id,
      label: d.label,
      name: d.name,
      browser: session?.browser ?? browser ?? null,
      os: session?.os ?? os ?? null,
      deviceType: session?.deviceType ?? ('other' as const),
      location: session ? locationOf(session) : null,
      lastIp: d.lastIp,
      firstSeenAt: d.firstSeenAt,
      lastSeenAt: d.lastSeenAt,
      trusted,
      trustedUntil: trusted ? d.trustedUntil : null,
      blocked: d.blockedAt !== null,
      blockedAt: d.blockedAt,
      current: currentDeviceHash !== null && d.deviceIdHash === currentDeviceHash,
    };
  }

  /** Revokes the device: untrusts it and ends its sessions, so even their access tokens stop working within seconds. */
  async revoke(userId: string, id: string): Promise<void> {
    const device = await this.owned(userId, id);
    if (device.blockedAt) throw new ConflictException('Unblock this device before you remove it');
    await this.devices.update({ id }, { revokedAt: new Date(), trustedUntil: null, name: null });
    const sessionsEnded = await this.sessions.terminateDevice(userId, device.deviceIdHash, 'revoked_by_user');
    await this.audit.record({
      action: 'auth:device-revoke',
      outcome: 'success',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { deviceId: id, label: device.label, sessionsEnded },
      targetLabel: device.name ?? device.label,
      changes: { device: change('Remembered', 'Removed') },
    });
  }
}
