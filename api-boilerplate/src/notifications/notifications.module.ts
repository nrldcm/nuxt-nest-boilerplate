import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { env } from '../config/env.js';
import { DevOutboxModule } from './dev-outbox.controller.js';
import { NotificationOutboxEntity } from './entities/notification-outbox.entity.js';
import { UserNotificationEntity } from './entities/user-notification.entity.js';
import { InAppNotificationsService } from './in-app-notifications.service.js';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';
import { createNotificationQueue } from './queue/bull-queue.js';
import { NOTIFICATION_QUEUE, type NotificationQueue } from './queue/queue-port.js';
import { buildTransports, NOTIFICATION_TRANSPORTS, NotificationsService, type Transports } from './notifications.service.js';

/** In production the dev outbox viewer is not even registered. */
export const devOutboxModules = () => (env().NODE_ENV !== 'production' ? [DevOutboxModule] : []);

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([NotificationOutboxEntity, UserNotificationEntity]), ...devOutboxModules()],
  controllers: [InboxController],
  providers: [
    { provide: NOTIFICATION_TRANSPORTS, useFactory: (): Transports => buildTransports(env()) },
    { provide: NOTIFICATION_QUEUE, useFactory: (): Promise<NotificationQueue | null> => createNotificationQueue(env()) },
    NotificationsService,
    InboxService,
    InAppNotificationsService,
  ],
  exports: [NotificationsService, InboxService, InAppNotificationsService, NOTIFICATION_QUEUE],
})
export class NotificationsModule {}
