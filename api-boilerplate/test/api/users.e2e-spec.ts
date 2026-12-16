import {
  bearer,
  createTestApp,
  createUser,
  login,
  roleId,
  STRONG_PASSWORD,
  uniqueEmail,
  type TestApp,
} from '../app.js';
import {
  adminId,
  adminToken,
  randomSuffix,
  userWithRole,
  type TestUser,
} from './helpers.js';

describe('users', () => {
  let t: TestApp;
  let admin: string;
  let superAdminId: string;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await adminToken(t);
    superAdminId = await adminId(t, admin);
  });
  afterAll(() => t.close());

  const users = (token: string) => ({
    list: (query: Record<string, string | number> = {}) =>
      t.http().get('/api/v1/users').query(query).set(bearer(token)),
    get: (id: string) => t.http().get(`/api/v1/users/${id}`).set(bearer(token)),
    create: (body: Record<string, unknown>) =>
      t.http().post('/api/v1/users').set(bearer(token)).send(body),
    update: (id: string, body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/users/${id}`).set(bearer(token)).send(body),
    status: (id: string, status: string) =>
      t
        .http()
        .patch(`/api/v1/users/${id}/status`)
        .set(bearer(token))
        .send({ status }),
    roles: (id: string, roleIds: string[]) =>
      t
        .http()
        .put(`/api/v1/users/${id}/roles`)
        .set(bearer(token))
        .send({ roleIds }),
    resetPassword: (id: string, newPassword: string) =>
      t
        .http()
        .post(`/api/v1/users/${id}/reset-password`)
        .set(bearer(token))
        .send({ newPassword }),
    revokeSessions: (id: string) =>
      t.http().delete(`/api/v1/users/${id}/sessions`).set(bearer(token)),
    remove: (id: string) =>
      t.http().delete(`/api/v1/users/${id}`).set(bearer(token)),
  });

  const validBody = () => ({
    email: uniqueEmail(),
    password: STRONG_PASSWORD,
    firstName: 'Ada',
    lastName: 'Lovelace',
  });

  describe('create', () => {
    it('creates a user with the default role', async () => {
      const body = validBody();
      const res = await users(admin)
        .create({ ...body, department: 'Engineering' })
        .expect(201);
      expect(res.body).toMatchObject({
        email: body.email,
        firstName: 'Ada',
        department: 'engineering',
        status: 'active',
        locked: false,
        createdById: superAdminId,
        roles: [expect.objectContaining({ name: 'user', level: 100 })],
      });
      expect(res.body).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(res.body)).not.toContain(STRONG_PASSWORD);
    });

    it.each([
      ['an unknown field', { isAdmin: true }],
      ['a bad email', { email: 'not-an-email' }],
      ['a weak password', { password: 'password' }],
      ['a repeated-character password', { password: 'Aaaaa-Passw0rd!' }],
      ['an empty name', { firstName: '   ' }],
      ['a control character in a name', { lastName: 'Bad\u0007Name' }],
      ['a bad status', { status: 'suspended' }],
      ['a malformed role id', { roleIds: ['nope'] }],
    ])('refuses %s with 400', async (_label, patch) => {
      const res = await users(admin)
        .create({ ...validBody(), ...patch })
        .expect(400);
      expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    });

    it('refuses a duplicate email regardless of case', async () => {
      const body = validBody();
      await users(admin).create(body).expect(201);
      await users(admin)
        .create({ ...validBody(), email: body.email.toUpperCase() })
        .expect(409);
    });

    it('refuses a password containing the name', async () => {
      await users(admin)
        .create({
          ...validBody(),
          firstName: 'Grace',
          password: 'Grace-Hopper-1906!',
        })
        .expect(409);
    });

    it('refuses unknown role ids', async () => {
      await users(admin)
        .create({
          ...validBody(),
          roleIds: ['00000000-0000-4000-8000-000000000000'],
        })
        .expect(404);
    });
  });

  describe('list', () => {
    const tag = randomSuffix();
    beforeAll(async () => {
      for (const [i, last] of ['Charlie', 'Alpha', 'Bravo'].entries()) {
        await createUser(t, admin, {
          lastName: `${last}${tag}`,
          department: `dept-${tag}`,
          firstName: `N${i}`,
        });
      }
      await createUser(t, admin, { lastName: `Pct%_${tag}` });
    });

    it('returns a page', async () => {
      const res = await users(admin).list().expect(200);
      expect(res.body).toMatchObject({
        page: 1,
        limit: 20,
        total: expect.any(Number),
        totalPages: expect.any(Number),
      });
      expect(res.body.items.length).toBeLessThanOrEqual(20);
    });

    it('searches, sorts and paginates', async () => {
      const all = await users(admin)
        .list({ search: tag.toUpperCase(), sort: 'lastName', order: 'asc' })
        .expect(200);
      expect(
        all.body.items.map((u: { lastName: string }) => u.lastName),
      ).toEqual([`Alpha${tag}`, `Bravo${tag}`, `Charlie${tag}`, `Pct%_${tag}`]);
      const page2 = await users(admin)
        .list({
          search: tag,
          sort: 'lastName',
          order: 'asc',
          limit: 2,
          page: 2,
        })
        .expect(200);
      expect(page2.body).toMatchObject({ total: 4, totalPages: 2, page: 2 });
      expect(
        page2.body.items.map((u: { lastName: string }) => u.lastName),
      ).toEqual([`Charlie${tag}`, `Pct%_${tag}`]);
    });

    it('treats LIKE wildcards in the search as literals', async () => {
      const res = await users(admin)
        .list({ search: `%_${tag}` })
        .expect(200);
      expect(
        res.body.items.map((u: { lastName: string }) => u.lastName),
      ).toEqual([`Pct%_${tag}`]);
      const none = await users(admin)
        .list({ search: `_lpha${tag}` })
        .expect(200);
      expect(none.body.total).toBe(0);
    });

    it('filters by department and status', async () => {
      const res = await users(admin)
        .list({ department: `dept-${tag}`, status: 'active' })
        .expect(200);
      expect(res.body.total).toBe(3);
      const none = await users(admin)
        .list({ department: `dept-${tag}`, status: 'suspended' })
        .expect(200);
      expect(none.body.total).toBe(0);
    });

    it.each([
      [{ limit: 101 }],
      [{ page: 0 }],
      [{ sort: 'passwordHash' }],
      [{ unknown: 'x' }],
      [{ status: 'gone' }],
    ])('refuses bad query %j', async (query) => {
      await users(admin).list(query).expect(400);
    });

    it('refuses a malformed id', async () => {
      await users(admin).get('not-a-uuid').expect(400);
      await users(admin)
        .get('00000000-0000-4000-8000-000000000000')
        .expect(404);
    });
  });

  describe('ABAC: the user role', () => {
    let self: TestUser;
    let other: { id: string };

    beforeAll(async () => {
      self = await userWithRole(t, admin, 'user', { department: 'finance' });
      other = await createUser(t, admin, { department: 'finance' });
    });

    it('sees only itself', async () => {
      const res = await users(self.token).list().expect(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items[0].id).toBe(self.id);
      await users(self.token).get(self.id).expect(200);
      await users(self.token).get(other.id).expect(404);
    });

    it('edits only its own name fields', async () => {
      const res = await users(self.token)
        .update(self.id, { firstName: 'Renamed' })
        .expect(200);
      expect(res.body.firstName).toBe('Renamed');
      await users(self.token)
        .update(self.id, { department: 'sales' })
        .expect(403);
      await users(self.token)
        .update(self.id, { email: uniqueEmail() })
        .expect(403);
      await users(self.token)
        .update(other.id, { firstName: 'Nope' })
        .expect(404);
    });

    it('cannot create, delete or manage users', async () => {
      await users(self.token).create(validBody()).expect(403);
      await users(self.token).remove(other.id).expect(403);
      await users(self.token).status(other.id, 'suspended').expect(403);
    });
  });

  describe('ABAC: managers and their department', () => {
    const dept = `sales-${randomSuffix()}`;
    let manager: TestUser;
    let colleague: { id: string };
    let outsider: { id: string };

    beforeAll(async () => {
      manager = await userWithRole(t, admin, 'manager', { department: dept });
      colleague = await createUser(t, admin, { department: dept });
      outsider = await createUser(t, admin, { department: 'other-dept' });
    });

    it('lists and reads only its department', async () => {
      const res = await users(manager.token).list({ limit: 100 }).expect(200);
      expect(res.body.total).toBe(2);
      expect(
        res.body.items.every(
          (u: { department: string }) => u.department === dept,
        ),
      ).toBe(true);
      await users(manager.token).get(colleague.id).expect(200);
      await users(manager.token).get(outsider.id).expect(404);
    });

    it('updates name fields but not the department or email', async () => {
      await users(manager.token)
        .update(colleague.id, { lastName: 'Updated' })
        .expect(200);
      await users(manager.token)
        .update(colleague.id, { department: 'other-dept' })
        .expect(403);
      await users(manager.token)
        .update(colleague.id, { email: uniqueEmail() })
        .expect(403);
      await users(manager.token)
        .update(outsider.id, { lastName: 'Nope' })
        .expect(404);
    });

    it('creates users only inside its department', async () => {
      await users(manager.token)
        .create({ ...validBody(), department: dept })
        .expect(201);
      await users(manager.token)
        .create({ ...validBody(), department: 'other-dept' })
        .expect(403);
      await users(manager.token).create(validBody()).expect(403);
    });

    it('manages status inside its department only', async () => {
      await users(manager.token).status(colleague.id, 'pending').expect(200);
      await users(manager.token).status(colleague.id, 'active').expect(200);
      await users(manager.token).status(outsider.id, 'suspended').expect(404);
    });

    it('assigns only roles below its own level', async () => {
      const userRole = await roleId(t, admin, 'user');
      const managerRole = await roleId(t, admin, 'manager');
      await users(manager.token).roles(colleague.id, [userRole]).expect(200);
      await users(manager.token).roles(colleague.id, [managerRole]).expect(403);
    });
  });

  describe('anti-escalation', () => {
    let adminUser: TestUser;
    let peerAdmin: { id: string };

    beforeAll(async () => {
      adminUser = await userWithRole(t, admin, 'admin');
      peerAdmin = await createUser(t, admin, {
        roleIds: [await roleId(t, admin, 'admin')],
      });
    });

    it('cannot manage its own account', async () => {
      await users(adminUser.token)
        .status(adminUser.id, 'suspended')
        .expect(403);
      await users(adminUser.token).remove(adminUser.id).expect(403);
      await users(adminUser.token).roles(adminUser.id, []).expect(403);
      await users(admin).remove(superAdminId).expect(403);
    });

    it('cannot manage users at or above its level', async () => {
      await users(adminUser.token)
        .status(peerAdmin.id, 'suspended')
        .expect(403);
      await users(adminUser.token)
        .resetPassword(peerAdmin.id, 'An0ther!Passw0rd-q')
        .expect(403);
      await users(adminUser.token)
        .update(peerAdmin.id, { firstName: 'Nope' })
        .expect(403);
      await users(adminUser.token).remove(superAdminId).expect(403);
    });

    it('cannot hand out roles at or above its level', async () => {
      const target = await createUser(t, admin);
      const adminRole = await roleId(t, admin, 'admin');
      await users(adminUser.token).roles(target.id, [adminRole]).expect(403);
      await users(adminUser.token)
        .create({ ...validBody(), roleIds: [adminRole] })
        .expect(403);
    });

    it('never assigns super_admin through the API', async () => {
      const target = await createUser(t, admin);
      await users(admin)
        .roles(target.id, [await roleId(t, admin, 'super_admin')])
        .expect(403);
    });

    it('applies a role change on the very next request', async () => {
      const target = await userWithRole(t, admin, 'user');
      await t
        .http()
        .get('/api/v1/audit-trail')
        .set(bearer(target.token))
        .expect(403);
      await users(admin)
        .roles(target.id, [await roleId(t, admin, 'auditor')])
        .expect(200);
      await t
        .http()
        .get('/api/v1/audit-trail')
        .set(bearer(target.token))
        .expect(200);
      await users(admin)
        .roles(target.id, [await roleId(t, admin, 'user')])
        .expect(200);
      await t
        .http()
        .get('/api/v1/audit-trail')
        .set(bearer(target.token))
        .expect(403);
    });
  });

  describe('assignable roles', () => {
    const assignable = (token: string) =>
      t.http().get('/api/v1/users/assignable-roles').set(bearer(token));
    const names = (body: { name: string }[]) => body.map((r) => r.name);
    let carrying: { id: string; name: string };

    beforeAll(async () => {
      const res = await t
        .http()
        .post('/api/v1/roles')
        .set(bearer(admin))
        .send({
          name: `carrier-${randomSuffix()}`,
          level: 150,
          grants: [{ permission: 'users:delete' }],
        })
        .expect(201);
      carrying = res.body;
    });

    it('lists every role below super admin for a super admin, highest level first', async () => {
      const res = await assignable(admin).expect(200);
      expect(names(res.body)).toEqual(
        expect.arrayContaining(['admin', 'auditor', 'manager', 'user', carrying.name]),
      );
      expect(names(res.body)).not.toContain('super_admin');
      const levels = res.body.map((r: { level: number }) => r.level);
      expect(levels).toEqual([...levels].sort((a, b) => b - a));
      expect(res.body.find((r: { name: string }) => r.name === 'user')).toEqual({
        id: await roleId(t, admin, 'user'),
        name: 'user',
        description: expect.any(String),
        level: 100,
      });
    });

    it('works for an admin without roles:read and hides roles at or above its level', async () => {
      const adminUser = await userWithRole(t, admin, 'admin');
      await t.http().get('/api/v1/roles').set(bearer(adminUser.token)).expect(403);
      const res = await assignable(adminUser.token).expect(200);
      expect(names(res.body)).toEqual(
        expect.arrayContaining(['auditor', 'manager', 'user', carrying.name]),
      );
      expect(names(res.body)).not.toContain('admin');
      expect(names(res.body)).not.toContain('super_admin');
      expect(res.body.every((r: { level: number }) => r.level < 500)).toBe(true);
    });

    it('lets a manager see the user role but not roles carrying permissions it lacks', async () => {
      const manager = await userWithRole(t, admin, 'manager', { department: 'ops' });
      const res = await assignable(manager.token).expect(200);
      expect(names(res.body)).toContain('user');
      expect(names(res.body)).not.toContain(carrying.name);
      expect(names(res.body)).not.toContain('auditor');
      expect(names(res.body)).not.toContain('manager');
    });

    it('is refused without users:create or users:assign-roles', async () => {
      const plain = await userWithRole(t, admin, 'user');
      const auditor = await userWithRole(t, admin, 'auditor');
      await assignable(plain.token).expect(403);
      await assignable(auditor.token).expect(403);
      await t.http().get('/api/v1/users/assignable-roles').expect(401);
    });
  });

  describe('account management', () => {
    it('resets a password and ends the sessions', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await users(admin).resetPassword(user.id, 'weak').expect(400);
      await users(admin)
        .resetPassword(user.id, 'An0ther!Passw0rd-q')
        .expect(204);
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(tokens.accessToken))
        .expect(401);
      await t
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: user.password })
        .expect(401);
      await login(t, user.email, 'An0ther!Passw0rd-q');
    });

    it('revokes sessions', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await users(admin).revokeSessions(user.id).expect(204);
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(tokens.accessToken))
        .expect(401);
      await t
        .http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
    });

    it('soft deletes, hides the user and frees the email', async () => {
      const user = await createUser(t, admin);
      const tokens = await login(t, user.email, user.password);
      await users(admin).remove(user.id).expect(204);
      await users(admin).get(user.id).expect(404);
      await users(admin).remove(user.id).expect(404);
      await t
        .http()
        .get('/api/v1/auth/me')
        .set(bearer(tokens.accessToken))
        .expect(401);
      const listed = await users(admin)
        .list({ search: user.email })
        .expect(200);
      expect(listed.body.total).toBe(0);
      await users(admin)
        .create({ ...validBody(), email: user.email })
        .expect(201);
    });

    it('keeps the row consistent under concurrent writes', async () => {
      const user = await createUser(t, admin);
      const results = await Promise.all(
        ['suspended', 'pending', 'suspended', 'pending', 'suspended'].map(
          (status) => users(admin).status(user.id, status),
        ),
      );
      const statuses = results.map((r) => r.status);
      expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
      expect(statuses).toContain(200);
      const final = await users(admin).get(user.id).expect(200);
      expect(['suspended', 'pending']).toContain(final.body.status);
    });

    it('refuses a duplicate email on update', async () => {
      const a = await createUser(t, admin);
      const b = await createUser(t, admin);
      await users(admin).update(b.id, { email: a.email }).expect(409);
      await users(admin).update(b.id, {}).expect(400);
    });
  });
});
