import type { NotificationSettings } from '../settings/settings.schemas.js';
import type { NotificationChannelPreferences, NotificationPreferences } from '../auth/entities/user-security.entities.js';
import type { NotificationCategory, NotificationSeverity } from './entities/user-notification.entity.js';

export const DEFAULT_CHANNELS: Record<NotificationCategory, NotificationChannelPreferences> = {
  security: { inApp: true, email: true, sms: false },
  account: { inApp: true, email: false, sms: false },
  system: { inApp: true, email: false, sms: false },
  app: { inApp: true, email: false, sms: false },
};

/** The user's saved choice per category, completed with the defaults (and ignored when the organization forbids opting out). */
export function effectivePreferences(
  saved: NotificationPreferences | null | undefined,
  org: Pick<NotificationSettings, 'allowUserOptOut'>,
): Record<NotificationCategory, NotificationChannelPreferences> {
  const result = structuredClone(DEFAULT_CHANNELS);
  if (!org.allowUserOptOut || !saved) return result;
  for (const category of Object.keys(result) as NotificationCategory[]) {
    const choice = saved[category];
    if (!choice) continue;
    for (const channel of ['inApp', 'email', 'sms'] as const) {
      if (typeof choice[channel] === 'boolean') result[category][channel] = choice[channel];
    }
  }
  return result;
}

/** In-app is always on for critical notifications; the organization switches cap email, SMS and (non-critical) in-app. */
export function resolveChannels(
  category: NotificationCategory,
  severity: NotificationSeverity,
  preferences: Record<NotificationCategory, NotificationChannelPreferences>,
  org: Pick<NotificationSettings, 'inApp' | 'email' | 'sms'>,
): NotificationChannelPreferences {
  const choice = preferences[category];
  return {
    inApp: severity === 'critical' ? true : choice.inApp && org.inApp,
    email: choice.email && org.email,
    sms: choice.sms && org.sms,
  };
}
