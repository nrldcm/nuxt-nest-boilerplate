import {
  bearer,
  createTestApp,
  createUser,
  login,
  roleId,
  type TestApp,
} from '../app.js';
import {
  adminToken,
  randomSuffix,
  userWithGrants,
  userWithRole,
  type TestUser,
} from './helpers.js';

describe('roles and permissions', () => {
  let t: TestApp;
  let superAdmin: string;
  let rbacAdmin: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    superAdmin = await adminToken(t);
    rbacAdmin = await userWithGrants(t, superAdmin, {
      level: 500,
      grants: [
        { permission: 'users:*' },
        { permission: 'roles:*' },
        { permission: 'permissions:read' },
        { permission: 'policies:*' },
      ],
    });
  });
  afterAll(() => t.close());

  const roles = (token: string) => ({
    list: () => t.http().get('/api/v1/roles').set(bearer(token)),
    get: (id: string) => t.http().get(`/api/v1/roles/${id}`).set(bearer(token)),
    create: (body: Record<string, unknown>) =>
      t.http().post('/api/v1/roles').set(bearer(token)).send(body),
    update: (id: string, body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/roles/${id}`).set(bearer(token)).send(body),
    grants: (id: string, grants: unknown[]) =>
      t
        .http()
        .put(`/api/v1/roles/${id}/grants`)
        .set(bearer(token))
        .send({ grants }),
    remove: (id: string) =>
      t.http().delete(`/api/v1/roles/${id}`).set(bearer(token)),
  });

  const roleName = () => `role-${randomSuffix()}`;

  it('keeps roles and permissions for super admin by default', async () => {
    const holders = [
      await userWithRole(t, superAdmin, 'admin'),
      await userWithRole(t, superAdmin, 'auditor'),
      await userWithRole(t, superAdmin, 'manager', { department: 'ops' }),
      await userWithRole(t, superAdmin, 'user'),
    ];
    const id = await roleId(t, superAdmin, 'user');
    for (const holder of holders) {
      await roles(holder.token).list().expect(403);
      await roles(holder.token).get(id).expect(403);
      await roles(holder.token).create({ name: roleName(), level: 10 }).expect(403);
      await roles(holder.token).grants(id, []).expect(403);
      await roles(holder.token).remove(id).expect(403);
      await t.http().get('/api/v1/permissions').set(bearer(holder.token)).expect(403);
    }
    await roles(superAdmin).list().expect(200);
    await t.http().get('/api/v1/permissions').set(bearer(superAdmin)).expect(200);
  });

  it('lets a super admin delegate role management to a custom role', async () => {
    const delegate = await userWithGrants(t, superAdmin, {
      level: 400,
      grants: [{ permission: 'roles:read' }, { permission: 'permissions:read' }],
    });
    await roles(delegate.token).list().expect(200);
    await t.http().get('/api/v1/permissions').set(bearer(delegate.token)).expect(200);
    await roles(delegate.token).create({ name: roleName(), level: 10 }).expect(403);
  });

  it('lists the permission catalog', async () => {
    const res = await t
      .http()
      .get('/api/v1/permissions')
      .set(bearer(rbacAdmin.token))
      .expect(200);
    const codes = res.body.map((p: { code: string }) => p.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        '*',
        'users:read',
        'users:*',
        'audit-trail:read',
        'audit-logs:read',
      ]),
    );
  });

  it('lists the built-in roles', async () => {
    const res = await roles(rbacAdmin.token).list().expect(200);
    const names = res.body.map((r: { name: string }) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'super_admin',
        'admin',
        'auditor',
        'manager',
        'user',
      ]),
    );
    expect(
      res.body.find((r: { name: string }) => r.name === 'user'),
    ).toMatchObject({ isSystem: true, level: 100 });
  });

  it('runs the full lifecycle of a custom role', async () => {
    const name = roleName();
    const created = await roles(rbacAdmin.token)
      .create({
        name,
        description: 'Support desk',
        level: 150,
        grants: [
          {
            permission: 'users:read',
            condition: {
              attr: 'resource.department',
              op: 'eq',
              value: 'support',
            },
          },
        ],
      })
      .expect(201);
    expect(created.body).toMatchObject({ name, level: 150, isSystem: false });
    expect(created.body.grants).toEqual([
      {
        permission: 'users:read',
        condition: { attr: 'resource.department', op: 'eq', value: 'support' },
        fields: null,
      },
    ]);
    const id = created.body.id as string;

    await roles(rbacAdmin.token).get(id).expect(200);
    const updated = await roles(rbacAdmin.token)
      .update(id, { description: 'Updated', level: 160 })
      .expect(200);
    expect(updated.body).toMatchObject({ description: 'Updated', level: 160 });
    const regranted = await roles(rbacAdmin.token)
      .grants(id, [
        { permission: 'users:update', fields: ['firstName'] },
        { permission: 'roles:read' },
      ])
      .expect(200);
    expect(
      regranted.body.grants
        .map((g: { permission: string }) => g.permission)
        .sort(),
    ).toEqual(['roles:read', 'users:update']);

    await roles(rbacAdmin.token).remove(id).expect(204);
    await roles(rbacAdmin.token).get(id).expect(404);
  });

  it('refuses duplicate and reserved names', async () => {
    const name = roleName();
    await roles(rbacAdmin.token).create({ name, level: 10 }).expect(201);
    await roles(rbacAdmin.token).create({ name, level: 10 }).expect(409);
    await roles(superAdmin)
      .create({ name: 'super_admin', level: 10 })
      .expect(409);
  });

  it.each([
    ['an invalid name', { name: 'Bad Name!', level: 10 }],
    ['level 0', { name: 'x-zero', level: 0 }],
    ['level 1000', { name: 'x-thousand', level: 1000 }],
    [
      'an unknown permission',
      { name: 'x-unknown', level: 10, grants: [{ permission: 'users:fly' }] },
    ],
    [
      'a duplicate permission',
      {
        name: 'x-dup',
        level: 10,
        grants: [{ permission: 'users:read' }, { permission: 'users:read' }],
      },
    ],
    [
      'an unknown attribute',
      {
        name: 'x-attr',
        level: 10,
        grants: [
          {
            permission: 'users:read',
            condition: { attr: 'resource.salary', op: 'eq', value: 1 },
          },
        ],
      },
    ],
    [
      'a mistyped value',
      {
        name: 'x-type',
        level: 10,
        grants: [
          {
            permission: 'roles:read',
            condition: { attr: 'resource.level', op: 'lt', value: 'high' },
          },
        ],
      },
    ],
    [
      'fields on a non field-scoped action',
      {
        name: 'x-fields',
        level: 10,
        grants: [{ permission: 'users:read', fields: ['email'] }],
      },
    ],
    [
      'an unknown field',
      {
        name: 'x-badfield',
        level: 10,
        grants: [{ permission: 'users:update', fields: ['passwordHash'] }],
      },
    ],
    ['an unknown body key', { name: 'x-extra', level: 10, isSystem: true }],
  ])('refuses %s with 400', async (_label, body) => {
    await roles(superAdmin).create(body).expect(400);
  });

  it('keeps role levels below the actor', async () => {
    await roles(rbacAdmin.token)
      .create({ name: roleName(), level: 500 })
      .expect(403);
    const high = await roles(superAdmin)
      .create({ name: roleName(), level: 600 })
      .expect(201);
    await roles(rbacAdmin.token)
      .update(high.body.id, { description: 'x' })
      .expect(403);
    await roles(rbacAdmin.token).remove(high.body.id).expect(403);
    const low = await roles(rbacAdmin.token)
      .create({ name: roleName(), level: 100 })
      .expect(201);
    await roles(rbacAdmin.token).update(low.body.id, { level: 500 }).expect(403);
  });

  it('keeps built-in roles immutable', async () => {
    for (const name of ['user', 'manager', 'auditor']) {
      const id = await roleId(t, rbacAdmin.token, name);
      await roles(rbacAdmin.token)
        .update(id, { description: 'hacked' })
        .expect(403);
      await roles(rbacAdmin.token)
        .grants(id, [{ permission: 'users:read' }])
        .expect(403);
      await roles(rbacAdmin.token).remove(id).expect(403);
    }
    await roles(superAdmin)
      .update(await roleId(t, superAdmin, 'admin'), { level: 900 })
      .expect(403);
  });

  it('only delegates permissions the actor holds unconditionally', async () => {
    await roles(rbacAdmin.token)
      .create({ name: roleName(), level: 10, grants: [{ permission: '*' }] })
      .expect(403);
    const manager = await userWithRole(t, superAdmin, 'manager', {
      department: 'ops',
    });
    await roles(manager.token)
      .create({ name: roleName(), level: 10 })
      .expect(403);
    await roles(superAdmin)
      .create({ name: roleName(), level: 10, grants: [{ permission: '*' }] })
      .expect(201);
  });

  it('refuses to delete a role that is still assigned', async () => {
    const role = await roles(rbacAdmin.token)
      .create({
        name: roleName(),
        level: 50,
        grants: [{ permission: 'roles:read' }],
      })
      .expect(201);
    const user = await createUser(t, rbacAdmin.token, { roleIds: [role.body.id] });
    await roles(rbacAdmin.token).remove(role.body.id).expect(409);
    await t
      .http()
      .put(`/api/v1/users/${user.id}/roles`)
      .set(bearer(rbacAdmin.token))
      .send({ roleIds: [] })
      .expect(200);
    await roles(rbacAdmin.token).remove(role.body.id).expect(204);
  });

  it('applies grant changes on the very next request', async () => {
    const role = await roles(rbacAdmin.token)
      .create({ name: roleName(), level: 50, grants: [] })
      .expect(201);
    const user = await createUser(t, rbacAdmin.token, { roleIds: [role.body.id] });
    const { accessToken } = await login(t, user.email, user.password);
    const readRoles = () =>
      t.http().get('/api/v1/roles').set(bearer(accessToken));

    await readRoles().expect(403);
    await roles(rbacAdmin.token)
      .grants(role.body.id, [{ permission: 'roles:read' }])
      .expect(200);
    await readRoles().expect(200);
    await roles(rbacAdmin.token)
      .grants(role.body.id, [
        {
          permission: 'roles:read',
          condition: { attr: 'resource.level', op: 'lt', value: 60 },
        },
      ])
      .expect(200);
    const scoped = await readRoles().expect(200);
    expect(scoped.body.every((r: { level: number }) => r.level < 60)).toBe(
      true,
    );
    await roles(rbacAdmin.token).grants(role.body.id, []).expect(200);
    await readRoles().expect(403);
  });

  it('scopes the role list of a conditional grant to lower levels', async () => {
    const manager = await userWithGrants(t, superAdmin, {
      level: 200,
      grants: [
        {
          permission: 'roles:read',
          condition: {
            attr: 'resource.level',
            op: 'lt',
            value: { ref: 'subject.level' },
          },
        },
      ],
    });
    const res = await roles(manager.token).list().expect(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body.every((r: { level: number }) => r.level < 200)).toBe(true);
    await roles(manager.token)
      .get(await roleId(t, superAdmin, 'admin'))
      .expect(404);
  });
});
