import { DataSource } from 'typeorm';
import { NotificationOutboxEntity } from '../../dist/notifications/entities/notification-outbox.entity.js';
import { NOTIFICATION_TRANSPORTS, NotificationsService } from '../../dist/notifications/notifications.service.js';
import { ProviderError } from '../../dist/notifications/providers.js';
import { bearer, createTestApp, createUser, login, uniqueEmail, type TestApp } from '../app.js';
import { adminToken, waitFor } from './helpers.js';

interface Counts {
  inbox: { total: number; unread: number; bySeverity: Record<string, number>; byCategory: Record<string, number> };
  archived: { total: number };
  all: { total: number; unread: number };
}

interface Item {
  id: string;
  type: string;
  severity: string;
  read: boolean;
  archivedAt: string | null;
  createdAt: string;
}

const FINAL_PASSWORD = 'Final-Passw0rd!2026';

describe('notifications inbox', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
  });
  afterAll(() => t.close());

  const get = (path: string, token: string) => t.http().get(`/api/v1/notifications${path}`).set(bearer(token));
  const mutate = (method: 'post' | 'patch' | 'delete', path: string, token: string, body?: object) => {
    const request = t.http()[method](`/api/v1/notifications${path}`).set(bearer(token));
    return body ? request.send(body) : request;
  };
  const counts = async (token: string) => (await get('/counts', token).expect(200)).body as Counts;
  const list = async (token: string, query = '') => (await get(query ? `?${query}` : '', token).expect(200)).body as { items: Item[]; nextCursor: string | null };

  async function newUser() {
    const user = await createUser(t, admin);
    return { ...user, token: (await login(t, user.email, user.password)).accessToken };
  }

  /** Each admin password reset produces one critical notification; the user signs in again afterwards. */
  async function userWithCritical(times: number) {
    const user = await createUser(t, admin);
    for (let i = 0; i < times; i++) {
      const newPassword = i === times - 1 ? FINAL_PASSWORD : `Reset-Passw0rd!${i}${Math.floor(Math.random() * 1e6)}`;
      await t.http().post(`/api/v1/users/${user.id}/reset-password`).set(bearer(admin)).send({ newPassword }).expect(204);
    }
    const token = (await login(t, user.email, FINAL_PASSWORD)).accessToken;
    await waitFor(async () => ((await counts(token)).all.total >= times ? true : undefined));
    return { ...user, token };
  }

  const expectConsistent = (c: Counts) => {
    expect(c.inbox.total + c.archived.total).toBe(c.all.total);
    expect(c.inbox.unread).toBeLessThanOrEqual(c.inbox.total);
    const bySeverity = Object.values(c.inbox.bySeverity).reduce((a, b) => a + b, 0);
    const byCategory = Object.values(c.inbox.byCategory).reduce((a, b) => a + b, 0);
    expect(bySeverity).toBe(c.inbox.unread);
    expect(byCategory).toBe(c.inbox.unread);
  };

  it('is empty for a new user and counts start at zero', async () => {
    const user = await newUser();
    expect(await counts(user.token)).toEqual({
      inbox: { total: 0, unread: 0, bySeverity: { critical: 0, warning: 0, info: 0 }, byCategory: { security: 0, account: 0, system: 0, app: 0 } },
      archived: { total: 0 },
      all: { total: 0, unread: 0 },
    });
    expect(await list(user.token)).toEqual({ items: [], nextCursor: null });
  });

  it('requires authentication', async () => {
    await t.http().get('/api/v1/notifications').expect(401);
    await t.http().get('/api/v1/notifications/counts').expect(401);
  });

  it('groups failed sign-ins within 15 minutes into one row and makes it unread again', async () => {
    const user = await newUser();
    const wrong = () => t.http().post('/api/v1/auth/login').send({ email: user.email, password: 'Wrong-Passw0rd!9' }).expect(401);
    await wrong();
    const page = await waitFor(async () => {
      const res = await list(user.token);
      return res.items.length === 1 ? res : undefined;
    });
    expect(page.items[0]).toMatchObject({ type: 'security.login-failed', severity: 'warning', read: false });
    expect(page.items[0]).not.toHaveProperty('details');
    const id = page.items[0]!.id;

    await wrong();
    const detail = await waitFor(async () => {
      const res = (await get(`/${id}`, user.token)).body;
      return res.details?.attempts?.count === 2 ? res : undefined;
    });
    expect(detail.details.attempts.recent).toHaveLength(2);
    expect(detail.details.ip).toEqual(expect.any(String));
    expect((await list(user.token)).items).toHaveLength(1);
    expect((await counts(user.token)).inbox.unread).toBe(1);

    await mutate('patch', `/${id}`, user.token, { read: true }).expect(200);
    expect((await counts(user.token)).inbox.unread).toBe(0);
    await t.http().post('/api/v1/auth/login').send({ email: user.email, password: 'Wrong-Passw0rd!9' }).expect((res) => expect([401]).toContain(res.status));
    await waitFor(async () => ((await get(`/${id}`, user.token)).body.read === false ? true : undefined));
    expect((await list(user.token)).items.filter((i) => i.type === 'security.login-failed')).toHaveLength(1);
  });

  it('opening a notification does not mark it read', async () => {
    const user = await userWithCritical(1);
    const [item] = (await list(user.token)).items;
    await get(`/${item!.id}`, user.token).expect(200);
    expect((await get(`/${item!.id}`, user.token)).body.read).toBe(false);
  });

  it('shows who did it for admin actions, without the admin network details', async () => {
    const user = await userWithCritical(1);
    const [item] = (await list(user.token)).items;
    const detail = (await get(`/${item!.id}`, user.token)).body;
    expect(item).toMatchObject({ type: 'security.password-changed', severity: 'critical' });
    expect(detail.details.actor).toEqual({ name: expect.any(String), role: expect.any(String) });
    expect(detail.details).not.toHaveProperty('ip');
    expect(detail.details).not.toHaveProperty('device');
  });

  describe('pagination', () => {
    it('pages with a signed cursor, newest first, without gaps or repeats', async () => {
      const user = await userWithCritical(5);
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: { items: Item[]; nextCursor: string | null } = await list(user.token, `limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(5);
      const all = (await list(user.token)).items;
      expect(seen).toEqual(all.map((i) => i.id));
      const times = all.map((i) => new Date(i.createdAt).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    it('rejects an edited or foreign cursor with 400', async () => {
      const a = await userWithCritical(3);
      const b = await userWithCritical(3);
      const { nextCursor } = await list(a.token, 'limit=1');
      expect(nextCursor).toEqual(expect.any(String));
      await get(`?limit=1&cursor=${encodeURIComponent(nextCursor + 'x')}`, a.token).expect(400);
      await get(`?limit=1&cursor=${encodeURIComponent(nextCursor!.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')))}`, a.token).expect(400);
      await get(`?limit=1&cursor=${encodeURIComponent(nextCursor!)}`, b.token).expect(400);
      await get('?cursor=garbage', a.token).expect(400);
    });

    it('rejects page and offset parameters and bad limits', async () => {
      const user = await newUser();
      await get('?page=2', user.token).expect(400);
      await get('?offset=2', user.token).expect(400);
      await get('?limit=0', user.token).expect(400);
      await get('?limit=51', user.token).expect(400);
    });

    it('filters by box, unread, category and severity', async () => {
      const user = await userWithCritical(3);
      const [first, second] = (await list(user.token)).items;
      await mutate('patch', `/${first!.id}`, user.token, { archived: true }).expect(200);
      await mutate('patch', `/${second!.id}`, user.token, { read: true }).expect(200);
      expect((await list(user.token, 'box=inbox')).items).toHaveLength(2);
      expect((await list(user.token, 'box=archived')).items.map((i) => i.id)).toEqual([first!.id]);
      expect((await list(user.token, 'box=all')).items).toHaveLength(3);
      expect((await list(user.token, 'unread=true')).items).toHaveLength(1);
      expect((await list(user.token, 'category=security&severity=critical')).items).toHaveLength(2);
      expect((await list(user.token, 'category=system')).items).toHaveLength(0);
    });
  });

  describe('counts and mutations', () => {
    it('returns counts that match the rows after every action', async () => {
      const user = await userWithCritical(4);
      const ids = (await list(user.token)).items.map((i) => i.id);
      const initial = await counts(user.token);
      expect(initial.inbox).toMatchObject({ total: 4, unread: 4, bySeverity: { critical: 4 }, byCategory: { security: 4 } });
      expect(initial.all).toEqual({ total: 4, unread: 4 });
      expectConsistent(initial);

      const read = (await mutate('patch', `/${ids[0]}`, user.token, { read: true }).expect(200)).body;
      expect(read.notification).toMatchObject({ id: ids[0], read: true });
      expect(read.counts).toEqual(await counts(user.token));
      expect(read.counts.inbox.unread).toBe(3);
      expectConsistent(read.counts);

      const again = (await mutate('patch', `/${ids[0]}`, user.token, { read: true }).expect(200)).body;
      expect(again.counts).toEqual(read.counts);

      const archived = (await mutate('patch', `/${ids[1]}`, user.token, { archived: true }).expect(200)).body;
      expect(archived.counts.archived.total).toBe(1);
      expect(archived.counts.inbox.total).toBe(3);
      expect(archived.counts).toEqual(await counts(user.token));
      expectConsistent(archived.counts);

      const unarchived = (await mutate('patch', `/${ids[1]}`, user.token, { archived: false }).expect(200)).body;
      expect(unarchived.counts.archived.total).toBe(0);
      expectConsistent(unarchived.counts);

      const unread = (await mutate('patch', `/${ids[0]}`, user.token, { read: false }).expect(200)).body;
      expect(unread.counts.inbox.unread).toBe(3);

      const archivedRead = (await mutate('post', '/archive-read', user.token).expect(200)).body;
      expect(archivedRead.counts).toEqual(await counts(user.token));
      expectConsistent(archivedRead.counts);

      const all = (await mutate('post', '/read-all', user.token, {}).expect(200)).body;
      expect(all.counts.all.unread).toBe(0);
      expect(all.counts.inbox.unread).toBe(0);
      expectConsistent(all.counts);
      expect((await mutate('post', '/read-all', user.token, {}).expect(200)).body.updated).toBe(0);
    });

    it('read-all can be limited to a category', async () => {
      const user = await userWithCritical(2);
      const none = (await mutate('post', '/read-all', user.token, { category: 'system' }).expect(200)).body;
      expect(none.counts.inbox.unread).toBe(2);
      const some = (await mutate('post', '/read-all', user.token, { category: 'security' }).expect(200)).body;
      expect(some.counts.inbox.unread).toBe(0);
    });

    it('keeps counts and rows consistent when read and archive race', async () => {
      const user = await userWithCritical(2);
      const [item] = (await list(user.token)).items;
      const [a, b] = await Promise.all([
        mutate('patch', `/${item!.id}`, user.token, { read: true }),
        mutate('patch', `/${item!.id}`, user.token, { archived: true }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const final = (await get(`/${item!.id}`, user.token).expect(200)).body;
      expect(final.archivedAt).not.toBeNull();
      expect(final.read).toBe(true);
      const c = await counts(user.token);
      expect(c.archived.total).toBe(1);
      expect(c.inbox.unread).toBe(1);
      expectConsistent(c);
    });

    it('refuses an empty patch', async () => {
      const user = await userWithCritical(1);
      const [item] = (await list(user.token)).items;
      await mutate('patch', `/${item!.id}`, user.token, {}).expect(400);
    });
  });

  describe('delete and bulk', () => {
    it('does not delete an unread critical notification (409), but deletes it once read', async () => {
      const user = await userWithCritical(1);
      const [item] = (await list(user.token)).items;
      await mutate('delete', `/${item!.id}`, user.token).expect(409);
      expect((await counts(user.token)).all.total).toBe(1);
      await mutate('patch', `/${item!.id}`, user.token, { read: true }).expect(200);
      const deleted = (await mutate('delete', `/${item!.id}`, user.token).expect(200)).body;
      expect(deleted.counts.all.total).toBe(0);
      await mutate('delete', `/${item!.id}`, user.token).expect(404);
    });

    it('reports a result per id and applies the rest', async () => {
      const user = await userWithCritical(3);
      const stranger = await userWithCritical(1);
      const ids = (await list(user.token)).items.map((i) => i.id);
      const foreign = (await list(stranger.token)).items[0]!.id;
      const missing = '00000000-0000-4000-8000-000000000000';

      const read = (await mutate('post', '/bulk', user.token, { ids: [ids[0], foreign, missing], action: 'read' }).expect(200)).body;
      expect(read.results).toEqual([
        { id: ids[0], status: 'ok' },
        { id: foreign, status: 'not_found' },
        { id: missing, status: 'not_found' },
      ]);
      expect(read.counts.inbox.unread).toBe(2);
      expect((await counts(stranger.token)).inbox.unread).toBe(1);

      const deleted = (await mutate('post', '/bulk', user.token, { ids: [ids[0], ids[1]], action: 'delete' }).expect(200)).body;
      expect(deleted.results).toEqual([
        { id: ids[0], status: 'ok' },
        { id: ids[1], status: 'conflict' },
      ]);
      expect(deleted.counts.all.total).toBe(2);
      expectConsistent(deleted.counts);

      const archived = (await mutate('post', '/bulk', user.token, { ids: [ids[1], ids[2]], action: 'archive' }).expect(200)).body;
      expect(archived.counts.archived.total).toBe(2);
      const restored = (await mutate('post', '/bulk', user.token, { ids: [ids[1], ids[2]], action: 'unarchive' }).expect(200)).body;
      expect(restored.counts.archived.total).toBe(0);
      const unread = (await mutate('post', '/bulk', user.token, { ids: [ids[1], ids[2]], action: 'unread' }).expect(200)).body;
      expect(unread.counts.inbox.unread).toBe(2);
    });

    it('limits a bulk request to 100 ids and rejects bad input', async () => {
      const user = await newUser();
      const ids = Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      await mutate('post', '/bulk', user.token, { ids, action: 'read' }).expect(400);
      await mutate('post', '/bulk', user.token, { ids: [], action: 'read' }).expect(400);
      await mutate('post', '/bulk', user.token, { ids: ['not-a-uuid'], action: 'read' }).expect(400);
      await mutate('post', '/bulk', user.token, { ids: [ids[0]], action: 'explode' }).expect(400);
    });
  });

  describe('ownership', () => {
    it('answers 404 for another user\'s notification on every route', async () => {
      const owner = await userWithCritical(1);
      const other = await newUser();
      const [item] = (await list(owner.token)).items;
      await get(`/${item!.id}`, other.token).expect(404);
      await mutate('patch', `/${item!.id}`, other.token, { read: true }).expect(404);
      await mutate('delete', `/${item!.id}`, other.token).expect(404);
      expect((await get(`/${item!.id}`, owner.token).expect(200)).body.read).toBe(false);
      expect((await list(other.token)).items).toHaveLength(0);
    });

    it('never touches another user\'s rows with read-all or archive-read', async () => {
      const owner = await userWithCritical(1);
      const other = await newUser();
      await mutate('post', '/read-all', other.token, {}).expect(200);
      await mutate('post', '/archive-read', other.token).expect(200);
      expect((await counts(owner.token)).inbox.unread).toBe(1);
    });
  });

  describe('retry loop', () => {
    it('sends a failed message again, once, whatever the milliseconds of its time', async () => {
      const service = t.app.get(NotificationsService);
      const transports = t.app.get(NOTIFICATION_TRANSPORTS);
      const rows = t.app.get(DataSource).getRepository(NotificationOutboxEntity);
      const before = transports.email;
      const send = vi.fn(async () => undefined);
      transports.email = { name: 'resend', send };
      try {
        const ids: string[] = [];
        for (let index = 0; index < 5; index++) {
          send.mockRejectedValueOnce(new ProviderError('resend', 'busy', true));
          const result = await service.send({ channel: 'email', to: uniqueEmail('retry'), template: 'new-device-login', data: { firstName: 'Ana', device: 'Chrome', ip: '1.1.1.1', time: 'now' } }, { wait: true });
          expect(result.status).toBe('pending');
          ids.push(result.id);
          // Times that are not a multiple of 10 ms: SQL Server rounds an untyped date and would then never find the row.
          await rows.update({ id: result.id }, { nextAttemptAt: new Date(Math.floor(Date.now() / 10) * 10 - 1_000 + 1 + index * 2) });
        }
        send.mockClear();
        await Promise.all([service.tick(), service.tick()]);
        for (const id of ids) expect(await rows.findOneBy({ id })).toMatchObject({ status: 'sent', attempts: 2 });
        expect(send).toHaveBeenCalledTimes(5);
      } finally {
        transports.email = before;
      }
    });
  });

  describe('dev outbox', () => {
    it('is visible to a super admin only', async () => {
      const user = await newUser();
      await t.http().get('/api/v1/dev/outbox').set(bearer(user.token)).expect(403);
      const res = await t.http().get('/api/v1/dev/outbox?limit=5').set(bearer(admin)).expect(200);
      expect(Array.isArray(res.body)).toBe(true);
    });
  });
});
