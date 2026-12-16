import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppSettingEntity } from './entities/app-setting.entity.js';
import { UpcomingModule } from '../schedule/schedule.module.js';
import { FeatureGuard } from './feature.js';
import { MaintenanceService } from './maintenance.service.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';
import { StatusController, StatusService } from './status.controller.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AppSettingEntity]), UpcomingModule],
  controllers: [SettingsController, StatusController],
  providers: [SettingsService, MaintenanceService, StatusService, FeatureGuard],
  exports: [SettingsService, MaintenanceService, FeatureGuard],
})
export class SettingsModule {}
