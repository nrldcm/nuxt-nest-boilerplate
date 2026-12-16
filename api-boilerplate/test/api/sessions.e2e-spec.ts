import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { UserSessionEntity } from '../../dist/auth/entities/user-session.entity.js';
import { UserDeviceEntity } from '../../dist/auth/entities/user-security.entities.js';
import { AuditTrailEntity } from '../../dist/audit/entities/audit-trail.entity.js';
import { UserEntity } from '../../dist/users/entities/user.entity.js';
import { bearer, createTestApp, createUser, roleId, type TestApp } from '../app.js';
import { adminToken, userWithRole, waitFor } from './helpers.js';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

interface SessionItem {
  id: string;
  userId: string;
  current: boolean;
  status: string;
  endReason: string | null;
  label: string;
  browser: string;
  os: string;
  deviceType: string;
  ip: string | null;
  location: { label: string } | null;
  authMethod: string;
  mfaMethod: string | null;
  app: unknown;
  lastSeenAt: string;
  lastActiveAt: string;
  endedAt: string | null;
}
interface SessionPage {
  items: SessionItem[];
  nextCursor: string | null;
  serverTime: string;
}
interface Signed {
  accessToken: string;
  refreshToken: string;
}

vi.hoisted(() => {
  process.env.SESSION_CACHE_TTL_MS = '1500';
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('active sessions', () => {
  let t: TestApp;
  let admin: string;
  let db: DataSource;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    db = t.app.get(DataSource);
  });
  afterAll(() => t.close());

  async function signIn(user: { email: string; password: string }, headers: Record<string, string> = {}, app: TestApp = t): Promise<Signed> {
    const res = await app
      .http()
      .post('/api/v1/auth/login')
      .set({ 'User-Agent': CHROME, ...headers })
      .send({ email: user.email, password: user.password })
      .expect(200);
    return res.body as Signed;
  }

  async function newUser(overrides: Parameters<typeof createUser>[2] = {}) {
    return createUser(t, admin, overrides);
  }

  const mine = async (token: string, query = '') => (await t.http().get(`/api/v1/auth/sessions${query}`).set(bearer(token)).expect(200)).body as SessionPage;
  const me = (token: string) => t.http().get('/api/v1/auth/me').set(bearer(token));
  const sessionRow = (id: string) => db.getRepository(UserSessionEntity).findOneByOrFail({ id });
  const sidOf = (token: string) => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;

  const expectTerminated = async (token: string) => {
    const res = await me(token).expect(401);
    expect(res.body.errorCode).toBe('session_terminated');
  };

  describe('sign-in', () => {
    it('records the session with the browser, IP, method and the sid of the access token', async () => {
      const user = await newUser();
      const tokens = await signIn(user, { 'X-Device-Id': 'device-one-abcdef' });
      const page = await mine(tokens.accessToken);
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeNull();
      expect(page.items[0]).toMatchObject({
        id: sidOf(tokens.accessToken),
        userId: user.id,
        current: true,
        status: 'active',
        endReason: null,
        label: 'Chrome on Windows',
        browser: 'Chrome',
        os: 'Windows',
        deviceType: 'desktop',
        authMethod: 'password',
        mfaMethod: null,
        app: null,
        endedAt: null,
      });
      expect(page.items[0]!.ip).toEqual(expect.any(String));
      expect(page.items[0]!.location).toEqual({ country: null, countryName: null, region: null, city: null, label: 'Local network' });
      expect(Math.abs(new Date(page.serverTime).getTime() - Date.now())).toBeLessThan(5_000);
      const row = await sessionRow(page.items[0]!.id);
      expect(row.deviceIdHash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.familyId).toBeTruthy();
    });

    it('lists the current session first, then the others by last seen, and tells phones from desktops', async () => {
      const user = await newUser();
      const first = await signIn(user);
      const phone = await signIn(user, { 'User-Agent': IPHONE });
      const page = await mine(first.accessToken);
      expect(page.items.map((s) => s.current)).toEqual([true, false]);
      expect(page.items[1]).toMatchObject({ id: sidOf(phone.accessToken), deviceType: 'mobile', os: 'iOS', browser: 'Safari' });
      const other = await mine(phone.accessToken);
      expect(other.items[0]!.id).toBe(sidOf(phone.accessToken));
    });

    it("does not show another user's sessions", async () => {
      const a = await newUser();
      const b = await newUser();
      await signIn(a);
      const tokens = await signIn(b);
      const page = await mine(tokens.accessToken);
      expect(page.items.every((s) => s.userId === b.id)).toBe(true);
    });

    it('requires authentication', async () => {
      await t.http().get('/api/v1/auth/sessions').expect(401);
      await t.http().post('/api/v1/auth/sessions/heartbeat').send({ active: true }).expect(401);
    });
  });

  describe('status', () => {
    it('goes active, idle and offline from the heartbeat, and shows terminated sessions with their reason', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const id = sidOf(tokens.accessToken);
      const repo = db.getRepository(UserSessionEntity);
      const ago = (ms: number) => new Date(Date.now() - ms);
      const statusOf = async () => (await mine(tokens.accessToken)).items.find((s) => s.id === id)!.status;

      expect(await statusOf()).toBe('active');
      await repo.update({ id }, { lastActiveAt: ago(6 * 60_000) });
      expect(await statusOf()).toBe('idle');
      await repo.update({ id }, { lastSeenAt: ago(120_000), lastActiveAt: ago(120_000) });
      // The request that reads the list is itself a sign of life, so read the row's own state through the admin view.
      const offline = (await t.http().get(`/api/v1/users/${user.id}/sessions`).set(bearer(admin)).expect(200)).body as SessionPage;
      expect(offline.items.find((s) => s.id === id)!.status).toBe('offline');
    });

    it('turns a lapsed refresh family into expired and moves it to the ended list', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const second = await signIn(user);
      const id = sidOf(second.accessToken);
      await db.getRepository(UserSessionEntity).update({ id }, { expiresAt: new Date(Date.now() - 1000) });
      const open = await mine(tokens.accessToken);
      expect(open.items.map((s) => s.id)).not.toContain(id);
      const ended = await mine(tokens.accessToken, '?include=ended');
      expect(ended.items.find((s) => s.id === id)).toMatchObject({ status: 'expired', endReason: 'expired' });
    });
  });

  describe('heartbeat', () => {
    it('answers 204 and records activity only when the user was active', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const id = sidOf(tokens.accessToken);
      const repo = db.getRepository(UserSessionEntity);
      const old = new Date(Date.now() - 4 * 60_000);
      await repo.update({ id }, { lastActiveAt: old, lastSeenAt: old });
      await sleep(20);
      await t.http().post('/api/v1/auth/sessions/heartbeat').set(bearer(tokens.accessToken)).send({ active: false }).expect(204);
      const afterIdle = await sessionRow(id);
      expect(afterIdle.lastActiveAt.getTime()).toBe(old.getTime());

      await t.http().post('/api/v1/auth/sessions/heartbeat').set(bearer(tokens.accessToken)).send({ active: true }).expect(204);
      const afterActive = await waitFor(async () => {
        const row = await sessionRow(id);
        return row.lastActiveAt.getTime() > old.getTime() ? row : undefined;
      });
      expect(afterActive.lastSeenAt.getTime()).toBeGreaterThan(old.getTime());
    });

    it.each([{}, { active: 'yes' }, { active: true, extra: 1 }])('rejects the body %j', async (body) => {
      const user = await newUser();
      const tokens = await signIn(user);
      await t.http().post('/api/v1/auth/sessions/heartbeat').set(bearer(tokens.accessToken)).send(body).expect(400);
    });
  });

  describe('ending a session', () => {
    it('logout ends its session at once: the access token stops with session_terminated and the refresh token with 401', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const other = await signIn(user);
      await me(tokens.accessToken).expect(200);
      await t.http().post('/api/v1/auth/logout').send({ refreshToken: tokens.refreshToken }).expect(204);
      await expectTerminated(tokens.accessToken);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(401);
      await me(other.accessToken).expect(200);
      const ended = await mine(other.accessToken, '?include=ended');
      expect(ended.items.find((s) => s.id === sidOf(tokens.accessToken))).toMatchObject({ status: 'terminated', endReason: 'logout', current: false });
    });

    it('answers a logout with an unknown token like any other', async () => {
      await t.http().post('/api/v1/auth/logout').send({ refreshToken: 'x'.repeat(43) }).expect(204);
    });

    it('lets a user end another of their sessions', async () => {
      const user = await newUser();
      const here = await signIn(user);
      const there = await signIn(user, { 'User-Agent': IPHONE });
      const id = sidOf(there.accessToken);
      await t.http().delete(`/api/v1/auth/sessions/${id}`).set(bearer(here.accessToken)).expect(204);
      await expectTerminated(there.accessToken);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: there.refreshToken }).expect(401);
      await me(here.accessToken).expect(200);
      const ended = await mine(here.accessToken, '?include=ended');
      expect(ended.items.find((s) => s.id === id)).toMatchObject({ status: 'terminated', endReason: 'revoked_by_user' });
    });

    it('treats ending the current session as a sign-out', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const other = await signIn(user);
      await t.http().delete(`/api/v1/auth/sessions/${sidOf(tokens.accessToken)}`).set(bearer(tokens.accessToken)).expect(204);
      await expectTerminated(tokens.accessToken);
      const ended = await mine(other.accessToken, '?include=ended');
      expect(ended.items.find((s) => s.id === sidOf(tokens.accessToken))?.endReason).toBe('logout');
    });

    it("answers 404 for someone else's session, an unknown one and one that already ended", async () => {
      const a = await newUser();
      const b = await newUser();
      const ta = await signIn(a);
      const tb = await signIn(b);
      await t.http().delete(`/api/v1/auth/sessions/${sidOf(tb.accessToken)}`).set(bearer(ta.accessToken)).expect(404);
      await me(tb.accessToken).expect(200);
      await t.http().delete('/api/v1/auth/sessions/does-not-exist').set(bearer(ta.accessToken)).expect(404);
      await t.http().delete('/api/v1/auth/sessions/not%20valid!').set(bearer(ta.accessToken)).expect(400);
      const extra = await signIn(a);
      await t.http().delete(`/api/v1/auth/sessions/${sidOf(extra.accessToken)}`).set(bearer(ta.accessToken)).expect(204);
      await t.http().delete(`/api/v1/auth/sessions/${sidOf(extra.accessToken)}`).set(bearer(ta.accessToken)).expect(404);
    });

    it('revoke-others ends every session but the current one', async () => {
      const user = await newUser();
      const here = await signIn(user);
      const one = await signIn(user);
      const two = await signIn(user);
      const res = await t.http().post('/api/v1/auth/sessions/revoke-others').set(bearer(here.accessToken)).expect(200);
      expect(res.body).toEqual({ revoked: 2 });
      await expectTerminated(one.accessToken);
      await expectTerminated(two.accessToken);
      await me(here.accessToken).expect(200);
      const page = await mine(here.accessToken);
      expect(page.items).toHaveLength(1);
      await t.http().post('/api/v1/auth/sessions/revoke-others').set(bearer(here.accessToken)).expect(200, { revoked: 0 });
    });

    it('stops a reused refresh token and marks the session', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const watcher = await signIn(user);
      const rotated = (await t.http().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(200)).body as Signed;
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(401);
      const row = await waitFor(async () => {
        const r = await sessionRow(sidOf(tokens.accessToken));
        return r.endedAt ? r : undefined;
      });
      expect(row.endReason).toBe('refresh_reuse');
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: rotated.refreshToken }).expect(401);
      await expectTerminated(rotated.accessToken);
      await me(watcher.accessToken).expect(200);
    });

    it('keeps the same session across a refresh and counts it as seen', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      const id = sidOf(tokens.accessToken);
      const old = new Date(Date.now() - 3_600_000);
      await db.getRepository(UserSessionEntity).update({ id }, { lastSeenAt: old });
      const rotated = (await t.http().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(200)).body as Signed;
      expect(sidOf(rotated.accessToken)).toBe(id);
      const row = await sessionRow(id);
      expect(row.lastSeenAt.getTime()).toBeGreaterThan(old.getTime());
      expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    });

    it('lists ended sessions in pages that neither skip nor repeat any', async () => {
      const user = await newUser();
      const keeper = await signIn(user);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const tokens = await signIn(user);
        ids.push(sidOf(tokens.accessToken));
        await t.http().post('/api/v1/auth/logout').send({ refreshToken: tokens.refreshToken }).expect(204);
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: SessionPage = await mine(keeper.accessToken, `?include=ended&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        const ended = page.items.filter((s) => s.endedAt);
        if (cursor) expect(page.items.every((s) => s.endedAt)).toBe(true);
        else expect(page.items.filter((s) => !s.endedAt)).toHaveLength(1);
        seen.push(...ended.map((s) => s.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(3);
      expect(seen.sort()).toEqual([...ids].sort());
    });

    it("rejects a cursor that was made for another user or edited", async () => {
      const a = await newUser();
      const b = await newUser();
      const ta = await signIn(a);
      for (let i = 0; i < 2; i++) {
        const s = await signIn(a);
        await t.http().post('/api/v1/auth/logout').send({ refreshToken: s.refreshToken }).expect(204);
      }
      const page = await mine(ta.accessToken, '?include=ended&limit=1');
      expect(page.nextCursor).toBeTruthy();
      const tb = await signIn(b);
      await t.http().get(`/api/v1/auth/sessions?include=ended&limit=1&cursor=${encodeURIComponent(page.nextCursor!)}`).set(bearer(tb.accessToken)).expect(400);
      await t.http().get(`/api/v1/auth/sessions?include=ended&limit=1&cursor=${encodeURIComponent(page.nextCursor! + 'x')}`).set(bearer(ta.accessToken)).expect(400);
    });
  });

  describe('every way a sign-in can end', () => {
    const reasonOf = async (token: string, viewer: string, userId: string) => {
      const res = await t.http().get(`/api/v1/users/${userId}/sessions?include=ended`).set(bearer(viewer)).expect(200);
      return (res.body as SessionPage).items.find((s) => s.id === sidOf(token));
    };

    it('sign out everywhere', async () => {
      const user = await newUser();
      const one = await signIn(user);
      const two = await signIn(user);
      await t.http().post('/api/v1/auth/logout-all').set(bearer(one.accessToken)).expect(204);
      await me(two.accessToken).expect(401);
      expect(await reasonOf(one.accessToken, admin, user.id)).toMatchObject({ status: 'terminated', endReason: 'logout' });
      expect(await reasonOf(two.accessToken, admin, user.id)).toMatchObject({ status: 'terminated', endReason: 'logout' });
    });

    it('password change', async () => {
      const user = await newUser();
      const one = await signIn(user);
      const two = await signIn(user);
      await t.http().post('/api/v1/auth/change-password').set(bearer(one.accessToken)).send({ currentPassword: user.password, newPassword: 'Another-Str0ng!Pass-9' }).expect(204);
      await me(two.accessToken).expect(401);
      expect(await reasonOf(one.accessToken, admin, user.id)).toMatchObject({ endReason: 'password_changed' });
      expect(await reasonOf(two.accessToken, admin, user.id)).toMatchObject({ endReason: 'password_changed' });
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: two.refreshToken }).expect(401);
    });

    it('administrator sets a new password', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      await t.http().post(`/api/v1/users/${user.id}/reset-password`).set(bearer(admin)).send({ newPassword: 'Admin-Set-Str0ng!Pass-1' }).expect(204);
      expect(await reasonOf(tokens.accessToken, admin, user.id)).toMatchObject({ endReason: 'password_changed' });
    });

    it('administrator ends every session', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      await t.http().delete(`/api/v1/users/${user.id}/sessions`).set(bearer(admin)).expect(204);
      await me(tokens.accessToken).expect(401);
      expect(await reasonOf(tokens.accessToken, admin, user.id)).toMatchObject({ status: 'terminated', endReason: 'revoked_by_admin' });
    });

    it('suspension', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      await t.http().patch(`/api/v1/users/${user.id}/status`).set(bearer(admin)).send({ status: 'suspended' }).expect(200);
      await me(tokens.accessToken).expect(401);
      expect(await reasonOf(tokens.accessToken, admin, user.id)).toMatchObject({ endReason: 'suspended' });
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken }).expect(401);
    });

    it('deletion, which also frees the phone number', async () => {
      const phone = `+6391${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
      const user = await newUser();
      const tokens = await signIn(user);
      await db.getRepository(UserEntity).update({ id: user.id }, { phone, phoneVerifiedAt: new Date() });
      await t.http().delete(`/api/v1/users/${user.id}`).set(bearer(admin)).expect(204);
      await me(tokens.accessToken).expect(401);
      const row = await db.getRepository(UserEntity).findOne({ where: { id: user.id }, withDeleted: true });
      expect(row).toMatchObject({ phone: null, phoneVerifiedAt: null, status: 'suspended' });
      const next = await newUser();
      await db.getRepository(UserEntity).update({ id: next.id }, { phone });
      expect((await db.getRepository(UserEntity).findOneByOrFail({ id: next.id })).phone).toBe(phone);
      const sessions = await db.getRepository(UserSessionEntity).findBy({ userId: user.id });
      expect(sessions.length).toBeGreaterThan(0);
      expect(sessions.every((s) => s.endReason === 'suspended')).toBe(true);
    });
  });

  describe('devices', () => {
    const deviceHeader = () => ({ 'X-Device-Id': `dev-${randomUUID()}` });
    const devices = async (token: string, headers: Record<string, string> = {}) =>
      (await t.http().get('/api/v1/auth/devices').set(bearer(token)).set(headers).expect(200)).body as { id: string; label: string; name: string | null; current: boolean }[];

    it('revoking a device ends its sessions at once, access token included', async () => {
      const user = await newUser();
      const home = deviceHeader();
      const away = deviceHeader();
      const homeTokens = await signIn(user, home);
      const awayTokens = await signIn(user, { ...away, 'User-Agent': IPHONE });
      const awayAgain = await signIn(user, away);
      const list = await devices(homeTokens.accessToken, home);
      const awayDevice = list.find((d) => !d.current)!;
      await t.http().delete(`/api/v1/auth/devices/${awayDevice.id}`).set(bearer(homeTokens.accessToken)).expect(204);
      await expectTerminated(awayTokens.accessToken);
      await expectTerminated(awayAgain.accessToken);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: awayTokens.refreshToken }).expect(401);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: awayAgain.refreshToken }).expect(401);
      await me(homeTokens.accessToken).expect(200);
      const ended = await mine(homeTokens.accessToken, '?include=ended');
      expect(ended.items.filter((s) => s.endReason === 'revoked_by_user')).toHaveLength(2);
      await t.http().delete(`/api/v1/auth/devices/${awayDevice.id}`).set(bearer(homeTokens.accessToken)).expect(404);
    });

    it('also ends a session that predates session tracking, found through its refresh token', async () => {
      const user = await newUser();
      const home = deviceHeader();
      const away = deviceHeader();
      const homeTokens = await signIn(user, home);
      const legacy = await signIn(user, away);
      await db.getRepository(UserSessionEntity).delete({ id: sidOf(legacy.accessToken) });
      await me(legacy.accessToken).expect(200);
      const awayDevice = (await devices(homeTokens.accessToken, home)).find((d) => !d.current)!;
      await t.http().delete(`/api/v1/auth/devices/${awayDevice.id}`).set(bearer(homeTokens.accessToken)).expect(204);
      await expectTerminated(legacy.accessToken);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: legacy.refreshToken }).expect(401);
      expect((await sessionRow(sidOf(legacy.accessToken))).endReason).toBe('revoked_by_user');
    });

    it('renames a device: trimmed, audited, kept across sign-ins, and reset by null', async () => {
      const user = await newUser();
      const header = deviceHeader();
      const tokens = await signIn(user, header);
      const [device] = await devices(tokens.accessToken, header);
      const res = await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tokens.accessToken)).set(header).send({ name: '  Work laptop  ' }).expect(200);
      expect(res.body).toMatchObject({ id: device!.id, name: 'Work laptop', label: 'Chrome on Windows', current: true });
      await signIn(user, header);
      expect((await devices(tokens.accessToken, header))[0]).toMatchObject({ name: 'Work laptop' });
      expect((await db.getRepository(UserDeviceEntity).findOneByOrFail({ id: device!.id })).name).toBe('Work laptop');

      const audited = await db.getRepository(AuditTrailEntity).findBy({ action: 'auth:device-rename', actorId: user.id });
      expect(audited).toHaveLength(1);
      expect(audited[0]!.details).toMatchObject({ deviceId: device!.id, to: 'Work laptop' });

      await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tokens.accessToken)).send({ name: null }).expect(200);
      expect((await devices(tokens.accessToken, header))[0]!.name).toBeNull();
    });

    it.each([[''], ['   '], ['x'.repeat(61)], ['bad\u0007name'], [42], [undefined]])('rejects the name %j', async (name) => {
      const user = await newUser();
      const header = deviceHeader();
      const tokens = await signIn(user, header);
      const [device] = await devices(tokens.accessToken, header);
      await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tokens.accessToken)).send(name === undefined ? {} : { name }).expect(400);
    });

    it('accepts the longest name and refuses extra fields', async () => {
      const user = await newUser();
      const header = deviceHeader();
      const tokens = await signIn(user, header);
      const [device] = await devices(tokens.accessToken, header);
      await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tokens.accessToken)).send({ name: 'n'.repeat(60) }).expect(200);
      await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tokens.accessToken)).send({ name: 'ok', trusted: true }).expect(400);
    });

    it("renames only the caller's own devices", async () => {
      const a = await newUser();
      const b = await newUser();
      const ha = deviceHeader();
      const ta = await signIn(a, ha);
      const tb = await signIn(b, deviceHeader());
      const [device] = await devices(ta.accessToken, ha);
      await t.http().patch(`/api/v1/auth/devices/${device!.id}`).set(bearer(tb.accessToken)).send({ name: 'mine now' }).expect(404);
      await t.http().patch(`/api/v1/auth/devices/${randomUUID()}`).set(bearer(ta.accessToken)).send({ name: 'ghost' }).expect(404);
      await t.http().patch('/api/v1/auth/devices/not-a-uuid').set(bearer(ta.accessToken)).send({ name: 'x' }).expect(400);
      expect((await devices(ta.accessToken, ha))[0]!.name).toBeNull();
    });
  });

  describe('administrators', () => {
    it('list the sessions of a user they can read, with IP and location', async () => {
      const user = await newUser({ department: 'sales' });
      const tokens = await signIn(user);
      const res = await t.http().get(`/api/v1/users/${user.id}/sessions`).set(bearer(admin)).expect(200);
      const page = res.body as SessionPage;
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ id: sidOf(tokens.accessToken), userId: user.id, current: false, status: 'active', label: 'Chrome on Windows' });
      expect(page.items[0]!.ip).toBeTruthy();
      expect(page.items[0]!.location?.label).toBe('Local network');
    });

    it('cannot see sessions outside their read scope, or of an unknown user', async () => {
      const manager = await userWithRole(t, admin, 'manager', { department: 'sales' });
      const inside = await newUser({ department: 'sales' });
      const outside = await newUser({ department: 'finance' });
      await signIn(inside);
      await signIn(outside);
      await t.http().get(`/api/v1/users/${inside.id}/sessions`).set(bearer(manager.token)).expect(200);
      await t.http().get(`/api/v1/users/${outside.id}/sessions`).set(bearer(manager.token)).expect(404);
      await t.http().get(`/api/v1/users/${randomUUID()}/sessions`).set(bearer(admin)).expect(404);
      await t.http().get('/api/v1/users/not-a-uuid/sessions').set(bearer(admin)).expect(400);
    });

    it('a plain user cannot read the sessions of anyone else', async () => {
      const plain = await userWithRole(t, admin, 'user');
      const other = await newUser();
      await t.http().get(`/api/v1/users/${other.id}/sessions`).set(bearer(plain.token)).expect(404);
    });

    it('end one session of a user, who is notified, and whose other sessions go on', async () => {
      const user = await newUser();
      const keep = await signIn(user);
      const target = await signIn(user, { 'User-Agent': IPHONE });
      const sid = sidOf(target.accessToken);
      await t.http().delete(`/api/v1/users/${user.id}/sessions/${sid}`).set(bearer(admin)).expect(204);
      await expectTerminated(target.accessToken);
      await t.http().post('/api/v1/auth/refresh').send({ refreshToken: target.refreshToken }).expect(401);
      await me(keep.accessToken).expect(200);
      expect(await sessionRow(sid)).toMatchObject({ endReason: 'revoked_by_admin' });
      await t.http().delete(`/api/v1/users/${user.id}/sessions/${sid}`).set(bearer(admin)).expect(404);

      const notification = await waitFor(async () => {
        const res = await t.http().get('/api/v1/notifications').set(bearer(keep.accessToken)).expect(200);
        return (res.body.items as { type: string; title: string }[]).find((n) => n.type === 'account.session-revoked');
      });
      expect(notification.title).toContain('Safari on iOS');
    });

    it('cannot end the session of a peer, of themselves through this route, or without the permission', async () => {
      const actor = await userWithRole(t, admin, 'admin');
      const peer = await newUser({ roleIds: [await roleId(t, admin, 'admin')] });
      const peerTokens = await signIn(peer);
      await t.http().delete(`/api/v1/users/${peer.id}/sessions/${sidOf(peerTokens.accessToken)}`).set(bearer(actor.token)).expect(403);
      await me(peerTokens.accessToken).expect(200);

      const manager = await userWithRole(t, admin, 'manager', { department: 'sales' });
      const member = await newUser({ department: 'sales' });
      const memberTokens = await signIn(member);
      await t.http().delete(`/api/v1/users/${member.id}/sessions/${sidOf(memberTokens.accessToken)}`).set(bearer(manager.token)).expect(204);
      const plain = await userWithRole(t, admin, 'user');
      await t.http().delete(`/api/v1/users/${member.id}/sessions/${sidOf(memberTokens.accessToken)}`).set(bearer(plain.token)).expect(403);
      const adminSession = (await mine(admin)).items[0]!;
      const me2 = (await t.http().get('/api/v1/auth/me').set(bearer(admin))).body.id as string;
      await t.http().delete(`/api/v1/users/${me2}/sessions/${adminSession.id}`).set(bearer(admin)).expect(403);
    });

    it('cannot end a session through another user', async () => {
      const a = await newUser();
      const b = await newUser();
      const tb = await signIn(b);
      await t.http().delete(`/api/v1/users/${a.id}/sessions/${sidOf(tb.accessToken)}`).set(bearer(admin)).expect(404);
      await me(tb.accessToken).expect(200);
    });
  });

  describe('notifications', () => {
    it('tells the user when they end their other sessions', async () => {
      const user = await newUser();
      const here = await signIn(user);
      await signIn(user);
      await signIn(user);
      await t.http().post('/api/v1/auth/sessions/revoke-others').set(bearer(here.accessToken)).expect(200);
      const item = await waitFor(async () => {
        const res = await t.http().get('/api/v1/notifications').set(bearer(here.accessToken)).expect(200);
        return (res.body.items as { type: string; body: string }[]).find((n) => n.type === 'security.sessions-revoked');
      });
      expect(item.body).toContain('2 other sessions');
    });
  });

  describe('sessions that predate session tracking', () => {
    it('keep working, get a row when they refresh, and can then be ended', async () => {
      const user = await newUser();
      const tokens = await signIn(user, { 'X-Device-Id': `dev-${randomUUID()}` });
      const id = sidOf(tokens.accessToken);
      await db.getRepository(UserSessionEntity).delete({ id });
      await me(tokens.accessToken).expect(200);
      await t.http().post('/api/v1/auth/sessions/heartbeat').set(bearer(tokens.accessToken)).send({ active: true }).expect(204);
      const rotated = (await t.http().post('/api/v1/auth/refresh').set('User-Agent', CHROME).send({ refreshToken: tokens.refreshToken }).expect(200)).body as Signed;
      const adopted = await sessionRow(id);
      expect(adopted).toMatchObject({ userId: user.id, authMethod: 'password', browser: 'Chrome', endedAt: null });
      expect(adopted.deviceIdHash).toMatch(/^[0-9a-f]{64}$/);
      const page = await mine(rotated.accessToken);
      expect(page.items).toHaveLength(1);
      await t.http().post('/api/v1/auth/logout').send({ refreshToken: rotated.refreshToken }).expect(204);
      await expectTerminated(rotated.accessToken);
    });

    it('can be signed out before they were ever refreshed', async () => {
      const user = await newUser();
      const tokens = await signIn(user);
      await db.getRepository(UserSessionEntity).delete({ id: sidOf(tokens.accessToken) });
      await t.http().post('/api/v1/auth/logout').send({ refreshToken: tokens.refreshToken }).expect(204);
      await expectTerminated(tokens.accessToken);
    });
  });

  describe('across instances', () => {
    it('another instance notices an ended session within the cache TTL, and no later', async () => {
      const second = await createTestApp();
      try {
        const user = await newUser();
        const tokens = await signIn(user);
        await second.http().get('/api/v1/auth/me').set(bearer(tokens.accessToken)).expect(200);
        await t.http().delete(`/api/v1/auth/sessions/${sidOf(tokens.accessToken)}`).set(bearer(tokens.accessToken)).expect(204);
        await second.http().get('/api/v1/auth/me').set(bearer(tokens.accessToken)).expect(200);
        await expectTerminated(tokens.accessToken);
        await sleep(1600);
        const res = await second.http().get('/api/v1/auth/me').set(bearer(tokens.accessToken)).expect(401);
        expect(res.body.errorCode).toBe('session_terminated');
      } finally {
        await second.close();
      }
    });
  });

  describe('response schemas', () => {
    it('documents the responses of the sessions, devices, step-up, MFA and security-settings endpoints', async () => {
      const doc = (await t.http().get('/docs/openapi.json').expect(200)).body as {
        paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>;
      };
      const documented: [string, string, string][] = [
        ['/api/v1/auth/sessions', 'get', '200'],
        ['/api/v1/auth/sessions/revoke-others', 'post', '200'],
        ['/api/v1/users/{id}/sessions', 'get', '200'],
        ['/api/v1/auth/devices', 'get', '200'],
        ['/api/v1/auth/devices/{id}', 'patch', '200'],
        ['/api/v1/auth/security-settings', 'get', '200'],
        ['/api/v1/auth/security-settings', 'put', '200'],
        ['/api/v1/auth/step-up/start', 'post', '200'],
        ['/api/v1/auth/step-up/verify', 'post', '200'],
        ['/api/v1/auth/step-up/challenge', 'post', '200'],
        ['/api/v1/auth/mfa/challenge', 'post', '200'],
        ['/api/v1/auth/mfa/verify', 'post', '200'],
        ['/api/v1/auth/phone', 'post', '200'],
        ['/api/v1/auth/phone/verify', 'post', '200'],
      ];
      for (const [path, method, status] of documented) {
        const schema = doc.paths[path]?.[method]?.responses[status]?.content?.['application/json']?.schema;
        expect(schema, `${method.toUpperCase()} ${path} ${status}`).toBeTruthy();
      }
      for (const [path, method, status] of [
        ['/api/v1/auth/sessions/heartbeat', 'post', '204'],
        ['/api/v1/auth/sessions/{id}', 'delete', '204'],
        ['/api/v1/users/{id}/sessions/{sid}', 'delete', '204'],
        ['/api/v1/auth/devices/{id}', 'delete', '204'],
      ] as const) {
        expect(doc.paths[path]?.[method]?.responses[status], `${method.toUpperCase()} ${path}`).toBeTruthy();
      }
    });
  });
});
