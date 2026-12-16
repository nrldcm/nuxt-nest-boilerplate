import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { deriveKey } from '../common/crypto/secrets.js';
import type { Env } from '../config/env.js';
import { DB_TYPE } from '../database/columns.js';
import { CursorCodec } from './cursor.js';
import {
  UserNotificationEntity,
  type NotificationCategory,
  type NotificationSeverity,
} from './entities/user-notification.entity.js';

export type InboxBox = 'inbox' | 'archived' | 'all';
export type BulkAction = 'read' | 'unread' | 'archive' | 'unarchive' | 'delete';

export interface NotificationSummary {
  id: string;
  category: NotificationCategory;
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  read: boolean;
  readAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
}

export interface NotificationCounts {
  inbox: {
    total: number;
    unread: number;
    bySeverity: Record<NotificationSeverity, number>;
    byCategory: Record<NotificationCategory, number>;
  };
  archived: { total: number };
  all: { total: number; unread: number };
}

export interface ListQuery {
  box: InboxBox;
  unread?: boolean | undefined;
  category?: NotificationCategory | undefined;
  severity?: NotificationSeverity | undefined;
  cursor?: string | undefined;
  limit: number;
}

export interface BulkResult {
  id: string;
  status: 'ok' | 'not_found' | 'conflict';
}

const SUMMARY_FIELDS = ['id', 'category', 'type', 'severity', 'title', 'body', 'readAt', 'archivedAt', 'createdAt'] as const;
const sum = (condition: string) => `COALESCE(SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END), 0)`;

export function toSummary(row: Pick<UserNotificationEntity, (typeof SUMMARY_FIELDS)[number]>): NotificationSummary {
  return {
    id: row.id,
    category: row.category,
    type: row.type,
    severity: row.severity,
    title: row.title,
    body: row.body,
    read: row.readAt !== null,
    readAt: row.readAt,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  };
}

/**
 * The signed-in user's inbox. Every statement carries `user_id = actor`, so another user's id
 * is simply not found. Counts are derived from row state, in the same transaction as the write.
 */
@Injectable()
export class InboxService {
  private readonly cursors: CursorCodec;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    this.cursors = new CursorCodec(deriveKey(config.get('OTP_PEPPER', { infer: true }), 'notifications-cursor'));
  }

  async list(userId: string, query: ListQuery): Promise<{ items: NotificationSummary[]; nextCursor: string | null }> {
    const position = query.cursor ? this.cursors.decode(userId, query.cursor) : undefined;
    const qb = this.dataSource
      .getRepository(UserNotificationEntity)
      .createQueryBuilder('n')
      .select(SUMMARY_FIELDS.map((f) => `n.${f}`))
      .where('n.userId = :userId', { userId });
    if (query.box === 'inbox') qb.andWhere('n.archivedAt IS NULL');
    if (query.box === 'archived') qb.andWhere('n.archivedAt IS NOT NULL');
    if (query.unread) qb.andWhere('n.readAt IS NULL');
    if (query.category) qb.andWhere('n.category = :category', { category: query.category });
    if (query.severity) qb.andWhere('n.severity = :severity', { severity: query.severity });
    if (position) {
      qb.andWhere('(n.createdAt < :at OR (n.createdAt = :at AND n.id < :after))', { at: DB_TYPE === 'mssql' ? position.createdAt.toISOString() : position.createdAt, after: position.id });
    }
    const rows = await qb.orderBy('n.createdAt', 'DESC').addOrderBy('n.id', 'DESC').limit(query.limit + 1).getMany();
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toSummary),
      nextCursor: rows.length > query.limit && last ? this.cursors.encode(userId, { createdAt: last.createdAt, id: last.id }) : null,
    };
  }

  async get(userId: string, id: string): Promise<UserNotificationEntity> {
    const row = await this.dataSource.getRepository(UserNotificationEntity).findOneBy({ id, userId });
    if (!row) throw new NotFoundException('Notification not found');
    return row;
  }

  /** One aggregate over the user's rows, answered from the (user_id, archived_at, read_at, severity, category) index. */
  async counts(userId: string, manager: EntityManager = this.dataSource.manager): Promise<NotificationCounts> {
    const raw = await manager
      .getRepository(UserNotificationEntity)
      .createQueryBuilder('n')
      .select(sum('n.archived_at IS NULL'), 'inbox_total')
      .addSelect(sum('n.archived_at IS NULL AND n.read_at IS NULL'), 'inbox_unread')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.severity = 'critical'"), 'sev_critical')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.severity = 'warning'"), 'sev_warning')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.severity = 'info'"), 'sev_info')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.category = 'security'"), 'cat_security')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.category = 'account'"), 'cat_account')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.category = 'app'"), 'cat_app')
      .addSelect(sum("n.archived_at IS NULL AND n.read_at IS NULL AND n.category = 'system'"), 'cat_system')
      .addSelect(sum('n.archived_at IS NOT NULL'), 'archived_total')
      .addSelect('COUNT(*)', 'all_total')
      .addSelect(sum('n.read_at IS NULL'), 'all_unread')
      .where('n.user_id = :userId', { userId })
      .getRawOne<Record<string, string | number | null>>();
    const n = (key: string) => Number(raw?.[key] ?? 0);
    return {
      inbox: {
        total: n('inbox_total'),
        unread: n('inbox_unread'),
        bySeverity: { critical: n('sev_critical'), warning: n('sev_warning'), info: n('sev_info') },
        byCategory: { security: n('cat_security'), account: n('cat_account'), system: n('cat_system'), app: n('cat_app') },
      },
      archived: { total: n('archived_total') },
      all: { total: n('all_total'), unread: n('all_unread') },
    };
  }

  async patch(userId: string, id: string, change: { read?: boolean | undefined; archived?: boolean | undefined }) {
    return this.dataSource.transaction(async (manager) => {
      await this.requireOwned(manager, userId, [id]);
      const now = new Date();
      if (change.read === false) await this.apply(manager, userId, [id], 'unread', now);
      if (change.read === true) await this.apply(manager, userId, [id], 'read', now);
      if (change.archived === true) await this.apply(manager, userId, [id], 'archive', now);
      if (change.archived === false) await this.apply(manager, userId, [id], 'unarchive', now);
      const row = await manager.getRepository(UserNotificationEntity).findOneByOrFail({ id, userId });
      return { notification: toSummary(row), counts: await this.counts(userId, manager) };
    });
  }

  async remove(userId: string, id: string) {
    return this.dataSource.transaction(async (manager) => {
      const [result] = await this.bulkIn(manager, userId, [id], 'delete', new Date());
      if (result!.status === 'not_found') throw new NotFoundException('Notification not found');
      if (result!.status === 'conflict') throw new ConflictException('Read a critical notification before deleting it');
      return { counts: await this.counts(userId, manager) };
    });
  }

  async readAll(userId: string, category?: NotificationCategory) {
    return this.dataSource.transaction(async (manager) => {
      const qb = manager
        .createQueryBuilder()
        .update(UserNotificationEntity)
        .set({ readAt: () => 'COALESCE(read_at, :now)' })
        .setParameter('now', new Date())
        .where('user_id = :userId AND read_at IS NULL', { userId });
      if (category) qb.andWhere('category = :category', { category });
      const result = await qb.updateEntity(false).execute();
      return { updated: result.affected ?? 0, counts: await this.counts(userId, manager) };
    });
  }

  async archiveRead(userId: string) {
    return this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(UserNotificationEntity)
        .set({ archivedAt: () => ':now' })
        .setParameter('now', new Date())
        .where('user_id = :userId AND archived_at IS NULL AND read_at IS NOT NULL', { userId })
        .updateEntity(false)
        .execute();
      return { updated: result.affected ?? 0, counts: await this.counts(userId, manager) };
    });
  }

  async bulk(userId: string, ids: string[], action: BulkAction) {
    const unique = [...new Set(ids)];
    return this.dataSource.transaction(async (manager) => {
      const results = await this.bulkIn(manager, userId, unique, action, new Date());
      return { results, counts: await this.counts(userId, manager) };
    });
  }

  async purgeOlderThan(date: Date): Promise<number> {
    const result = await this.dataSource
      .createQueryBuilder()
      .delete()
      .from(UserNotificationEntity)
      .where('created_at < :date', { date })
      .execute();
    return result.affected ?? 0;
  }

  private async requireOwned(manager: EntityManager, userId: string, ids: string[]): Promise<Set<string>> {
    const rows = await manager
      .getRepository(UserNotificationEntity)
      .createQueryBuilder('n')
      .select(['n.id', 'n.severity', 'n.readAt'])
      .where('n.userId = :userId AND n.id IN (:...ids)', { userId, ids })
      .getMany();
    if (ids.length === 1 && rows.length === 0) throw new NotFoundException('Notification not found');
    return new Set(rows.map((r) => r.id));
  }

  private async bulkIn(manager: EntityManager, userId: string, ids: string[], action: BulkAction, now: Date): Promise<BulkResult[]> {
    const rows = await manager
      .getRepository(UserNotificationEntity)
      .createQueryBuilder('n')
      .select(['n.id', 'n.severity', 'n.readAt'])
      .where('n.userId = :userId AND n.id IN (:...ids)', { userId, ids })
      .getMany();
    const owned = new Map(rows.map((r) => [r.id, r]));
    const results: BulkResult[] = ids.map((id) => {
      const row = owned.get(id);
      if (!row) return { id, status: 'not_found' as const };
      if (action === 'delete' && row.severity === 'critical' && row.readAt === null) return { id, status: 'conflict' as const };
      return { id, status: 'ok' as const };
    });
    const actionable = results.filter((r) => r.status === 'ok').map((r) => r.id);
    if (actionable.length > 0) await this.apply(manager, userId, actionable, action, now);
    return results;
  }

  /** Single idempotent statements: repeating one changes nothing, and concurrent ones always leave a consistent state. */
  private async apply(manager: EntityManager, userId: string, ids: string[], action: BulkAction, now: Date): Promise<void> {
    if (action === 'delete') {
      await manager
        .createQueryBuilder()
        .delete()
        .from(UserNotificationEntity)
        .where("user_id = :userId AND id IN (:...ids) AND NOT (severity = 'critical' AND read_at IS NULL)", { userId, ids })
        .execute();
      return;
    }
    const values: Record<BulkAction, Record<string, () => string> | Record<string, null>> = {
      read: { readAt: () => 'COALESCE(read_at, :now)' },
      unread: { readAt: null as never, archivedAt: null as never },
      archive: { readAt: () => 'COALESCE(read_at, :now)', archivedAt: () => 'COALESCE(archived_at, :now)' },
      unarchive: { archivedAt: null as never },
      delete: {},
    };
    await manager
      .createQueryBuilder()
      .update(UserNotificationEntity)
      .set(values[action] as never)
      .setParameter('now', now)
      .where('user_id = :userId AND id IN (:...ids)', { userId, ids })
      .updateEntity(false)
      .execute();
  }
}
