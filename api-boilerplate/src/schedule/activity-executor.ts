import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { ApiException } from '../common/http/api-exception.js';
import type { Env } from '../config/env.js';
import { SettingsService } from '../settings/settings.service.js';
import { ConfigAdminService } from '../system/config-admin.service.js';
import { findKey } from '../system/config-registry.js';
import { InstancesService } from '../system/instances.service.js';
import type { ActivityResult, ScheduledActivityEntity } from './entities/scheduled-activity.entity.js';
import { SETTLES } from './schedule-plan.js';

export const DEFAULT_MAINTENANCE_MESSAGE = "We're making an update. Please check back soon.";

/** What running an activity failed on, in words that are safe to store and show to administrators. */
export class ActivityFailure extends Error {}

const actorOf = (activity: ScheduledActivityEntity) => ({ id: activity.approvedById ?? activity.createdById ?? '' });

/**
 * Runs the start and end action of each activity type. Every action can be repeated safely, because a crash
 * between doing it and recording it makes the next instance do it again.
 */
@Injectable()
export class ActivityExecutor {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly settings: SettingsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get consoleEnabled(): boolean {
    return this.config.get('SYSTEM_CONSOLE_ENABLED', { infer: true });
  }

  private console() {
    if (!this.consoleEnabled) throw new ActivityFailure('The system console is turned off on this server.');
    return { config: this.moduleRef.get(ConfigAdminService, { strict: false }), instances: this.moduleRef.get(InstancesService, { strict: false }) };
  }

  async start(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    try {
      switch (activity.type) {
        case 'restart':
          return await this.restart(activity);
        case 'maintenance':
          return await this.maintenanceOn(activity);
        case 'feature_downtime':
          return await this.featuresOff(activity);
        case 'config_change':
          return await this.applyConfig(activity);
        default:
          return { outcome: 'announced' };
      }
    } catch (error) {
      if (error instanceof ActivityFailure) throw error;
      throw new ActivityFailure(error instanceof ApiException || error instanceof Error ? error.message : 'Unexpected error');
    }
  }

  async end(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    switch (activity.type) {
      case 'maintenance':
        return this.maintenanceOff(activity);
      case 'feature_downtime':
        return this.featuresOn(activity);
      default:
        return { ...activity.result, outcome: 'completed' };
    }
  }

  /** For types that finish by themselves, whether what they started is over. */
  async settled(activity: ScheduledActivityEntity): Promise<boolean> {
    if (!SETTLES.has(activity.type)) return true;
    const requestId = activity.result?.restartRequestId;
    if (!requestId) return true;
    return this.console().instances.isRestartSettled(requestId);
  }

  private async restart(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const { instances } = this.console();
    const request = await instances.requestRestart(
      actorOf(activity),
      { service: activity.payload.service ?? 'api', mode: activity.payload.mode ?? 'rolling', reason: `Scheduled: ${activity.title}` },
      { requestId: activity.id, scheduledActivityId: activity.id },
    );
    return { outcome: 'restart-requested', restartRequestId: request.requestId };
  }

  private async applyConfig(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const { config, instances } = this.console();
    const service = activity.payload.service ?? 'api';
    let version;
    try {
      version = await config.restoreVersionNumber(actorOf(activity), service, activity.payload.version ?? 0, `Scheduled: ${activity.title}`, { preApproved: true, scheduledActivityId: activity.id });
    } catch (error) {
      if (error instanceof ApiException && (error.getResponse() as { errorCode?: string }).errorCode === 'no_changes') return { outcome: 'nothing-to-change' };
      throw error;
    }
    const needsRestart = version.changes.some((change) => findKey(service, change.key)?.reload === 'restart');
    const mode = activity.payload.restart ?? 'rolling';
    if (!needsRestart || mode === 'none') return { outcome: 'applied', configVersion: version.version };
    const request = await instances.requestRestart(actorOf(activity), { service, mode, reason: `Scheduled: ${activity.title}` }, { requestId: activity.id, scheduledActivityId: activity.id });
    return { outcome: 'applied-and-restarting', configVersion: version.version, restartRequestId: request.requestId };
  }

  private async maintenanceOn(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const before = (await this.settings.all()).maintenance;
    if (before.enabled) return { outcome: 'already-on', previous: { enabled: true } };
    await this.settings.update(actorOf(activity), {
      maintenance: { enabled: true, message: activity.message ?? DEFAULT_MAINTENANCE_MESSAGE, startsAt: null, endsAt: activity.endsAt?.toISOString() ?? null },
    });
    return { outcome: 'maintenance-on', previous: { enabled: false, message: before.message, endsAt: before.endsAt } };
  }

  private async maintenanceOff(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const previous = activity.result?.previous as { enabled?: boolean; message?: string; endsAt?: string | null } | undefined;
    if (previous?.enabled !== false) return { ...activity.result, outcome: 'completed' };
    await this.settings.update(actorOf(activity), { maintenance: { enabled: false, message: previous.message ?? DEFAULT_MAINTENANCE_MESSAGE, startsAt: null, endsAt: previous.endsAt ?? null } });
    return { ...activity.result, outcome: 'maintenance-off' };
  }

  private async featuresOff(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const keys = activity.payload.features ?? [];
    const settings = await this.settings.all();
    const wasOn = keys.filter((key) => settings.features[key]?.enabled !== false);
    const until = activity.endsAt?.toISOString() ?? null;
    const message = activity.message ?? undefined;
    await this.settings.update(actorOf(activity), {
      features: Object.fromEntries(keys.map((key) => [key, { enabled: false, until, ...(message ? { message } : {}) }])),
    });
    return { outcome: 'features-off', previous: { features: wasOn } };
  }

  private async featuresOn(activity: ScheduledActivityEntity): Promise<ActivityResult> {
    const restore = (activity.result?.previous as { features?: string[] } | undefined)?.features ?? [];
    if (restore.length > 0) await this.settings.update(actorOf(activity), { features: Object.fromEntries(restore.map((key) => [key, { enabled: true }])) });
    return { ...activity.result, outcome: 'features-on' };
  }
}
