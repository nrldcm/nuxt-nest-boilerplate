import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogsController, AuditLogsQueryService } from './audit-logs.controller.js';
import { AuditRetentionService } from './audit-retention.service.js';
import { ReadableTrailService } from './audit-trail-readable.service.js';
import { AuditTrailController, AuditTrailQueryService } from './audit-trail.controller.js';
import { AuditService } from './audit.service.js';
import { AuditLogEntity } from './entities/audit-log.entity.js';
import { AuditTrailEntity } from './entities/audit-trail.entity.js';
import { RecentWritesListener } from './recent-writes.listener.js';
import { RequestAuditService } from './request-audit.service.js';
import { SecurityEventsListener } from './security-events.listener.js';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditTrailEntity, AuditLogEntity])],
  controllers: [AuditTrailController, AuditLogsController],
  providers: [AuditService, AuditTrailQueryService, ReadableTrailService, AuditLogsQueryService, RequestAuditService, AuditRetentionService, SecurityEventsListener, RecentWritesListener],
  exports: [AuditService, RequestAuditService],
})
export class AuditModule {}
