import type { ConfigService } from '@nestjs/config';
import type { ModuleRef } from '@nestjs/core';
import { ApiException } from '../common/http/api-exception.js';
import type { SettingsService } from '../settings/settings.service.js';
import { ConfigAdminService } from '../system/config-admin.service.js';
import { InstancesService } from '../system/instances.service.js';
import { ActivityExecutor, ActivityFailure, DEFAULT_MAINTENANCE_MESSAGE } from './activity-executor.js';
import type { ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';

const ENDS = new Date('2026-12-15T15:00:00Z');

function activity(patch: Partial<ScheduledActivityEntity>): ScheduledActivityEntity {
  return { id: 'act-1', type: 'update', title: 'Job', startsAt: new Date('2026-12-15T14:00:00Z'), endsAt: ENDS, payload: {}, message: null, createdById: 'creator', approvedById: null, result: null, ...patch } as ScheduledActivityEntity;
}

function setup(options: { console?: boolean; maintenance?: { enabled: boolean; message: string; endsAt: string | null }; features?: Record<string, { enabled: boolean }> } = {}) {
  const settings = {
    all: vi.fn(async () => ({ maintenance: options.maintenance ?? { enabled: false, message: 'Old message', endsAt: null }, features: options.features ?? {} })),
    update: vi.fn(async () => undefined),
  };
  const config = { restoreVersionNumber: vi.fn(), approvalsRequired: 1 };
  const instances = { requestRestart: vi.fn(async (_actor: unknown, input: { mode: string }, extra: { requestId: string }) => ({ requestId: extra.requestId, mode: input.mode })), isRestartSettled: vi.fn(async () => true) };
  const moduleRef = { get: (token: unknown) => (token === ConfigAdminService ? config : token === InstancesService ? instances : undefined) };
  const executor = new ActivityExecutor(moduleRef as unknown as ModuleRef, settings as unknown as SettingsService, { get: () => options.console ?? true } as unknown as ConfigService<never, true>);
  return { executor, settings, config, instances };
}

describe('ActivityExecutor', () => {
  describe('maintenance', () => {
    it('turns maintenance on with the note, until the end time, and remembers what it replaced', async () => {
      const { executor, settings } = setup();
      const result = await executor.start(activity({ type: 'maintenance', message: 'Making it faster.' }));
      expect(settings.update).toHaveBeenCalledWith({ id: 'creator' }, { maintenance: { enabled: true, message: 'Making it faster.', startsAt: null, endsAt: ENDS.toISOString() } });
      expect(result).toMatchObject({ outcome: 'maintenance-on', previous: { enabled: false, message: 'Old message' } });
    });

    it('uses a plain default message', async () => {
      const { executor, settings } = setup();
      await executor.start(activity({ type: 'maintenance' }));
      expect(settings.update).toHaveBeenCalledWith(expect.anything(), { maintenance: expect.objectContaining({ message: DEFAULT_MAINTENANCE_MESSAGE }) });
    });

    it('leaves maintenance that was already on alone, at the start and at the end', async () => {
      const { executor, settings } = setup({ maintenance: { enabled: true, message: 'Manual', endsAt: null } });
      const started = await executor.start(activity({ type: 'maintenance' }));
      expect(started.outcome).toBe('already-on');
      await executor.end(activity({ type: 'maintenance', result: started }));
      expect(settings.update).not.toHaveBeenCalled();
    });

    it('turns it off again at the end and restores the message', async () => {
      const { executor, settings } = setup();
      const started = await executor.start(activity({ type: 'maintenance' }));
      settings.update.mockClear();
      const ended = await executor.end(activity({ type: 'maintenance', result: started }));
      expect(settings.update).toHaveBeenCalledWith({ id: 'creator' }, { maintenance: { enabled: false, message: 'Old message', startsAt: null, endsAt: null } });
      expect(ended.outcome).toBe('maintenance-off');
    });
  });

  describe('feature downtime', () => {
    const payload = { features: ['auth.social.facebook', 'mfa.sms'] };

    it('switches the features off until the end time', async () => {
      const { executor, settings } = setup();
      await executor.start(activity({ type: 'feature_downtime', payload, message: 'Use email instead.' }));
      expect(settings.update).toHaveBeenCalledWith({ id: 'creator' }, { features: { 'auth.social.facebook': { enabled: false, until: ENDS.toISOString(), message: 'Use email instead.' }, 'mfa.sms': { enabled: false, until: ENDS.toISOString(), message: 'Use email instead.' } } });
    });

    it('switches back on only what it switched off', async () => {
      const { executor, settings } = setup({ features: { 'mfa.sms': { enabled: false } } });
      const started = await executor.start(activity({ type: 'feature_downtime', payload }));
      expect(started.previous).toEqual({ features: ['auth.social.facebook'] });
      settings.update.mockClear();
      await executor.end(activity({ type: 'feature_downtime', payload, result: started }));
      expect(settings.update).toHaveBeenCalledWith({ id: 'creator' }, { features: { 'auth.social.facebook': { enabled: true } } });
    });
  });

  describe('restart', () => {
    it('asks for the restart with the activity id as the request id, so a retry changes nothing', async () => {
      const { executor, instances } = setup();
      const result = await executor.start(activity({ type: 'restart', payload: { service: 'api', mode: 'all' }, approvedById: 'approver' }));
      expect(instances.requestRestart).toHaveBeenCalledWith({ id: 'approver' }, { service: 'api', mode: 'all', reason: 'Scheduled: Job' }, { requestId: 'act-1', scheduledActivityId: 'act-1' });
      expect(result).toEqual({ outcome: 'restart-requested', restartRequestId: 'act-1' });
    });

    it('fails with the reason when restarts are refused', async () => {
      const { executor, instances } = setup();
      instances.requestRestart.mockRejectedValueOnce(new ApiException(409, 'restart_unsupervised', 'Restart is turned off because nothing starts the server again.'));
      await expect(executor.start(activity({ type: 'restart', payload: { service: 'api', mode: 'all' } }))).rejects.toThrow(new ActivityFailure('Restart is turned off because nothing starts the server again.'));
    });

    it('fails when the console is off', async () => {
      const { executor } = setup({ console: false });
      await expect(executor.start(activity({ type: 'restart', payload: { service: 'api', mode: 'all' } }))).rejects.toThrow('The system console is turned off');
    });

    it('is settled when the servers are back, and at once when no restart was asked for', async () => {
      const { executor, instances } = setup();
      expect(await executor.settled(activity({ type: 'restart', result: { restartRequestId: 'act-1' } }))).toBe(true);
      instances.isRestartSettled.mockResolvedValueOnce(false);
      expect(await executor.settled(activity({ type: 'restart', result: { restartRequestId: 'act-1' } }))).toBe(false);
      expect(await executor.settled(activity({ type: 'config_change', result: { outcome: 'applied' } }))).toBe(true);
    });
  });

  describe('config change', () => {
    const base = { type: 'config_change' as const, payload: { service: 'api' as const, version: 3, restart: 'rolling' as const } };

    it('applies the saved version as already approved, then restarts when a key needs it', async () => {
      const { executor, config, instances } = setup();
      config.restoreVersionNumber.mockResolvedValue({ version: 9, changes: [{ key: 'LOGIN_LOCKOUT_MINUTES' }] });
      const result = await executor.start(activity(base));
      expect(config.restoreVersionNumber).toHaveBeenCalledWith({ id: 'creator' }, 'api', 3, 'Scheduled: Job', { preApproved: true, scheduledActivityId: 'act-1' });
      expect(instances.requestRestart).toHaveBeenCalledWith(expect.anything(), { service: 'api', mode: 'rolling', reason: 'Scheduled: Job' }, { requestId: 'act-1', scheduledActivityId: 'act-1' });
      expect(result).toEqual({ outcome: 'applied-and-restarting', configVersion: 9, restartRequestId: 'act-1' });
    });

    it('does not restart for a hot key or when told not to', async () => {
      const { executor, config, instances } = setup();
      config.restoreVersionNumber.mockResolvedValue({ version: 9, changes: [{ key: 'SCHEDULE_DEFAULT_TIMEZONE' }] });
      expect(await executor.start(activity(base))).toEqual({ outcome: 'applied', configVersion: 9 });
      config.restoreVersionNumber.mockResolvedValue({ version: 10, changes: [{ key: 'LOGIN_LOCKOUT_MINUTES' }] });
      expect(await executor.start(activity({ ...base, payload: { ...base.payload, restart: 'none' } }))).toEqual({ outcome: 'applied', configVersion: 10 });
      expect(instances.requestRestart).not.toHaveBeenCalled();
    });

    it('treats a version that is already in effect as done', async () => {
      const { executor, config } = setup();
      config.restoreVersionNumber.mockRejectedValue(new ApiException(400, 'no_changes', 'Nothing would change'));
      expect(await executor.start(activity(base))).toEqual({ outcome: 'nothing-to-change' });
    });

    it('fails when the version cannot be applied', async () => {
      const { executor, config } = setup();
      config.restoreVersionNumber.mockRejectedValue(new ApiException(400, 'config_invalid', 'These values are not valid: LOGIN_LOCKOUT_MINUTES'));
      await expect(executor.start(activity(base))).rejects.toBeInstanceOf(ActivityFailure);
    });
  });

  it('only announces for an update or a custom notice', async () => {
    const { executor, settings, instances, config } = setup();
    for (const type of ['update', 'custom'] as const) expect(await executor.start(activity({ type }))).toEqual({ outcome: 'announced' });
    expect(await executor.end(activity({ type: 'update' }))).toEqual({ outcome: 'completed' });
    expect(settings.update).not.toHaveBeenCalled();
    expect(instances.requestRestart).not.toHaveBeenCalled();
    expect(config.restoreVersionNumber).not.toHaveBeenCalled();
  });
});
