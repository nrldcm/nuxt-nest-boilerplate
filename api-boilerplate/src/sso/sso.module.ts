import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { AppNotificationsService } from './app-notifications.service.js';
import { SsoClientsController } from './sso-clients.controller.js';
import { SsoClientsService } from './sso-clients.service.js';
import { SsoKeys } from './sso-keys.js';
import { SsoController } from './sso.controller.js';
import { SsoService } from './sso.service.js';

/** OpenID Connect provider: lets apps on other domains sign their users in through this server. */
@Module({
  imports: [SettingsModule],
  controllers: [SsoClientsController, SsoController],
  providers: [SsoClientsService, SsoKeys, SsoService, AppNotificationsService],
})
export class SsoModule {}
