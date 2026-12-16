import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthenticationModule, type Duration } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessControlModule } from './access-control/access-control.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AccountModule } from './auth/account.module.js';
import { AuthModule } from './auth/auth.module.js';
import { IdentityModule } from './auth/identity.module.js';
import { RateLimitModule } from './common/rate-limit.module.js';
import { env, loadEnv } from './config/env.js';
import { openDataSource } from './database/data-source-factory.js';
import { ReadReplicaModule } from './database/read-replica.js';
import { typeOrmOptions } from './database/typeorm-options.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ScheduleModule } from './schedule/schedule.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { SsoModule } from './sso/sso.module.js';
import { SystemModule } from './system/system.module.js';
import { FileLogModule } from './common/file-log.module.js';
import { HealthModule } from './health/health.controller.js';
import { MetricsModule } from './metrics/metrics.controller.js';
import { PoliciesModule } from './policies/policies.module.js';
import { RolesModule } from './roles/roles.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, cache: true, validate: (raw) => loadEnv(raw) }),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        ...typeOrmOptions(env()),
        migrationsRun: env().DB_MIGRATIONS_RUN,
        retryAttempts: 10,
        retryDelay: 3000,
      }),
      dataSourceFactory: async (options) => openDataSource(options!, env().DB_REPLICA_POOL_SIZE),
    }),
    AuthenticationModule.forRootAsync({
      useFactory: () => {
        const config = env();
        return {
          accessToken: {
            key: config.JWT_ACCESS_SECRET,
            ttl: config.ACCESS_TOKEN_TTL as Duration,
            issuer: config.JWT_ISSUER,
            audience: config.JWT_AUDIENCE,
            type: 'at+jwt',
          },
          refreshToken: {
            ttl: config.REFRESH_TOKEN_TTL as Duration,
            absoluteTtl: config.REFRESH_TOKEN_ABSOLUTE_TTL as Duration,
          },
          password: { logN: config.PASSWORD_HASH_LOG_N },
          mfa: { encryption: { keys: [config.MFA_ENCRYPTION_KEY] }, issuer: config.MFA_ISSUER },
        };
      },
    }),
    ReadReplicaModule,
    RateLimitModule,
    AuthorizationModule.forRoot(),
    MetricsModule,
    FileLogModule,
    AuditModule,
    AccessControlModule,
    SettingsModule,
    SystemModule,
    ScheduleModule,
    NotificationsModule,
    AuthModule,
    IdentityModule,
    AccountModule,
    SsoModule,
    UsersModule,
    RolesModule,
    PoliciesModule,
    HealthModule,
  ],
})
export class AppModule {}
