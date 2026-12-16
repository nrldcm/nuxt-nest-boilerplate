import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActivitiesController } from './activities.controller.js';
import { ActivitiesService } from './activities.service.js';
import { ActivityExecutor } from './activity-executor.js';
import { CallerRoles } from './caller-roles.js';
import { SCHEDULE_ENTITIES } from './entities/index.js';
import { LeaseService } from './lease.service.js';
import { NoticeService } from './notice.service.js';
import { RunnerService } from './runner.service.js';
import { ScheduleSchema } from './schedule-schema.js';
import { UpcomingService } from './upcoming.service.js';

/** What the public status endpoint needs, kept apart so the settings module can import it without a cycle. */
@Module({
  imports: [TypeOrmModule.forFeature(SCHEDULE_ENTITIES)],
  providers: [ScheduleSchema, UpcomingService, CallerRoles],
  exports: [ScheduleSchema, UpcomingService, CallerRoles],
})
export class UpcomingModule {}

@Module({
  imports: [TypeOrmModule.forFeature(SCHEDULE_ENTITIES), UpcomingModule],
  controllers: [ActivitiesController],
  providers: [LeaseService, NoticeService, ActivityExecutor, ActivitiesService, RunnerService],
  exports: [RunnerService, ActivitiesService, NoticeService],
})
export class ScheduleModule {}
