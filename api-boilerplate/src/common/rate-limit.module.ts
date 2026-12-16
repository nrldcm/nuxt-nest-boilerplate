import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { env } from '../config/env.js';

/** Imported after AuthenticationModule so the tracker sees the signed-in user. */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{ name: 'default', ttl: env().THROTTLE_TTL_MS, limit: env().THROTTLE_LIMIT }],
        getTracker: (req: Record<string, any>) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`),
      }),
    }),
  ],
  providers: [ThrottlerGuard, { provide: APP_GUARD, useExisting: ThrottlerGuard }],
})
export class RateLimitModule {}
