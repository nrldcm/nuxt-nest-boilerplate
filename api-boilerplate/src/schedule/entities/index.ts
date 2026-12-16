import { ActivityNoticeEntity } from './activity-notice.entity.js';
import { ScheduledActivityEntity } from './scheduled-activity.entity.js';
import { SchedulerLeaseEntity } from './scheduler-lease.entity.js';

export const SCHEDULE_ENTITIES = [ScheduledActivityEntity, SchedulerLeaseEntity, ActivityNoticeEntity];
