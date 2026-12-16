import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { env } from '../config/env.js';
import { ConfigAdminService } from './config-admin.service.js';
import { SystemConsoleGuard } from './console.guard.js';
import { DrainState } from './drain-state.js';
import { SYSTEM_ENTITIES } from './entities/index.js';
import { InstancesService } from './instances.service.js';
import { ProcessControl } from './process-control.js';
import { RestartService } from './restart.service.js';
import { RuntimeConfigService } from './runtime-config.service.js';
import { SystemConsoleController } from './system-console.controller.js';
import { SystemNotifier } from './system-notifier.js';

@Global()
@Module({
  providers: [DrainState, ProcessControl, RuntimeConfigService],
  exports: [DrainState, ProcessControl, RuntimeConfigService],
})
export class RuntimeModule {}

@Module({
  imports: [TypeOrmModule.forFeature(SYSTEM_ENTITIES)],
  controllers: [SystemConsoleController],
  providers: [ConfigAdminService, InstancesService, RestartService, SystemConsoleGuard, SystemNotifier],
  exports: [ConfigAdminService, InstancesService, RestartService],
})
export class SystemConsoleModule {}

/** The console's routes, permissions and instance registry exist only when SYSTEM_CONSOLE_ENABLED=true. */
export const systemConsoleModules = () => (env().SYSTEM_CONSOLE_ENABLED ? [SystemConsoleModule] : []);

@Module({ imports: [RuntimeModule, ...systemConsoleModules()] })
export class SystemModule {}
