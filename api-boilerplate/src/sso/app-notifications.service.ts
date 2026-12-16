import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { MoreThanOrEqual, type DataSource } from 'typeorm';
import { UserSecuritySettingsEntity } from '../auth/entities/user-security.entities.js';
import { UserSessionEntity } from '../auth/entities/user-session.entity.js';
import { ApiException } from '../common/http/api-exception.js';
import { plainText } from '../common/plain-text.js';
import { newId } from '../database/columns.js';
import { effectivePreferences, resolveChannels } from '../notifications/delivery-preferences.js';
import { UserNotificationEntity } from '../notifications/entities/user-notification.entity.js';
import { SettingsService } from '../settings/settings.service.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { CLIENT_ID_CLAIM, hasScope } from './sso-protocol.js';
import { SsoClientsService } from './sso-clients.service.js';
import { SsoService } from './sso.service.js';
import type { AppNotificationInput } from './sso.schemas.js';

export const APP_NOTIFICATION_LIMITS = { perAppPerHour: 300, perPersonPerHour: 10, titleMax: 80, bodyMax: 300 } as const;
const HOUR_MS = 3_600_000;

const invalidToken = () => new ApiException(401, 'invalid_token', 'The access token is invalid, expired or has no notifications scope');

/**
 * An app signed in through single sign-on may leave a message in the in-app inbox of a person, if its registration has
 * the `notifications` scope. What keeps it from being abused:
 *  - it is always labelled with the name the app was registered with ("Sample money app: ..."), and the category is
 *    `app`, which is never critical and never an email or text unless the person chose that for apps;
 *  - the text is plain: one line, no links, no markup, short;
 *  - the person is the one the token is for, or someone who has signed in to this very app before;
 *  - per app and per person there is a limit per hour (counted in the table, so it holds with several servers).
 */
@Injectable()
export class AppNotificationsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly sso: SsoService,
    private readonly clients: SsoClientsService,
    private readonly settings: SettingsService,
  ) {}

  async send(accessToken: string | undefined, input: AppNotificationInput): Promise<{ delivered: boolean }> {
    const claims = accessToken ? await this.sso.verifyAppToken(accessToken) : null;
    if (!claims || !hasScope(claims, 'notifications')) throw invalidToken();
    const client = await this.clients.findActive(String(claims[CLIENT_ID_CLAIM]));
    if (!client) throw invalidToken();

    const title = plainText(input.title, APP_NOTIFICATION_LIMITS.titleMax);
    const body = plainText(input.body, APP_NOTIFICATION_LIMITS.bodyMax);
    if (!title || !body) throw new ApiException(400, 'invalid_message', 'The title and the text must be plain text without links.');

    const userId = input.to ?? claims.sub;
    if (userId !== claims.sub) {
      // Only people who signed in to this app, and the same answer whether or not the person exists.
      const known = await this.dataSource.getRepository(UserSessionEntity).existsBy({ userId, clientId: client.clientId });
      if (!known) throw new ApiException(404, 'recipient_not_found', 'That person has not signed in to this app.');
    }
    const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: userId, status: 'active' });
    if (!user) throw new ApiException(404, 'recipient_not_found', 'That person has not signed in to this app.');

    await this.enforceLimits(client.clientId, userId);

    const org = await this.settings.notifications();
    const saved = await this.dataSource.getRepository(UserSecuritySettingsEntity).findOneBy({ userId });
    const channels = resolveChannels('app', input.severity, effectivePreferences(saved?.notificationPreferences, org), org);
    if (!channels.inApp) return { delivered: false };
    const now = new Date();
    await this.dataSource.getRepository(UserNotificationEntity).insert({
      id: newId(),
      userId,
      category: 'app',
      type: `app.${client.clientId}`.slice(0, 60),
      severity: input.severity,
      title: `${client.name}: ${title}`.slice(0, 200),
      body,
      details: { occurredAt: now.toISOString(), actions: [], actor: { name: client.name, role: 'app' } } as never,
      readAt: null,
      archivedAt: null,
      createdAt: now,
    });
    return { delivered: true };
  }

  private async enforceLimits(clientId: string, userId: string): Promise<void> {
    const since = new Date(Date.now() - HOUR_MS);
    const rows = this.dataSource.getRepository(UserNotificationEntity);
    const type = `app.${clientId}`.slice(0, 60);
    const [perApp, perPerson] = await Promise.all([rows.countBy({ type, createdAt: MoreThanOrEqual(since) }), rows.countBy({ type, userId, createdAt: MoreThanOrEqual(since) })]);
    if (perApp >= APP_NOTIFICATION_LIMITS.perAppPerHour || perPerson >= APP_NOTIFICATION_LIMITS.perPersonPerHour) {
      throw new ApiException(429, 'rate_limited', 'This app sent too many messages. Try again later.', { headers: { 'Retry-After': '600' } });
    }
  }
}
