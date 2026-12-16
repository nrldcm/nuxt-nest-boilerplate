import { bearer, createTestApp, type TestApp } from '../app.js';
import {
  adminToken,
  randomSuffix,
  userWithGrants,
  userWithRole,
  type TestUser,
} from './helpers.js';

describe('policies', () => {
  let t: TestApp;
  let superAdmin: string;
  let rbacAdmin: TestUser;
  let auditor: TestUser;

  beforeAll(async () => {
    t = await createTestApp();
    superAdmin = await adminToken(t);
    rbacAdmin = await userWithGrants(t, superAdmin, {
      level: 500,
      grants: [
        { permission: 'users:*' },
        { permission: 'policies:*' },
        { permission: 'audit-trail:read' },
      ],
    });
    auditor = await userWithGrants(t, superAdmin, {
      level: 300,
      grants: [
        { permission: 'users:read' },
        { permission: 'policies:read' },
        { permission: 'policies:simulate' },
      ],
    });
  });
  afterAll(() => t.close());

  const policies = (token: string) => ({
    list: (query: Record<string, string> = {}) =>
      t.http().get('/api/v1/policies').query(query).set(bearer(token)),
    create: (body: Record<string, unknown>) =>
      t.http().post('/api/v1/policies').set(bearer(token)).send(body),
    update: (id: string, body: Record<string, unknown>) =>
      t.http().patch(`/api/v1/policies/${id}`).set(bearer(token)).send(body),
    remove: (id: string) =>
      t.http().delete(`/api/v1/policies/${id}`).set(bearer(token)),
    simulate: (body: Record<string, unknown>) =>
      t.http().post('/api/v1/policies/simulate').set(bearer(token)).send(body),
  });

  const policyName = () => `policy-${randomSuffix()}`;
  const onlyFor = (userId: string) => ({
    attr: 'subject.id',
    op: 'eq',
    value: userId,
  });

  it('keeps policies for super admin by default', async () => {
    const holders = [
      await userWithRole(t, superAdmin, 'admin'),
      await userWithRole(t, superAdmin, 'auditor'),
      await userWithRole(t, superAdmin, 'manager', { department: 'ops' }),
    ];
    for (const holder of holders) {
      await policies(holder.token).list().expect(403);
      await t.http().get('/api/v1/policies/attributes').set(bearer(holder.token)).expect(403);
      await policies(holder.token)
        .create({ name: policyName(), effect: 'deny', actions: ['users:delete'] })
        .expect(403);
      await policies(holder.token)
        .simulate({ userId: holder.id, action: 'users:read' })
        .expect(403);
    }
    await policies(superAdmin).list().expect(200);
  });

  it('describes the attribute catalog', async () => {
    const res = await t
      .http()
      .get('/api/v1/policies/attributes')
      .set(bearer(rbacAdmin.token))
      .expect(200);
    expect(res.body.operators).toEqual(
      expect.arrayContaining(['eq', 'in', 'cidr', 'exists']),
    );
    expect(res.body.subject.map((a: { name: string }) => a.name)).toEqual(
      expect.arrayContaining(['id', 'department', 'mfa']),
    );
    expect(res.body.environment.map((a: { name: string }) => a.name)).toEqual([
      'ip',
      'localDay',
      'localHour',
      'hour',
      'dayOfWeek',
    ]);
    expect(res.body.resources.users).toContainEqual(
      expect.objectContaining({ name: 'department', label: 'Department' }),
    );
    expect(res.body.fieldScopedActions['users:update']).toContain('firstName');
    expect(res.body.timeZone).toEqual(expect.any(String));
  });

  it('gives the catalog to role editors too, and to nobody else', async () => {
    const attributes = (token: string) =>
      t.http().get('/api/v1/policies/attributes').set(bearer(token));
    const roleReader = await userWithGrants(t, superAdmin, {
      level: 20,
      grants: [{ permission: 'roles:read' }],
    });
    await attributes(roleReader.token).expect(200);
    const nobody = await userWithRole(t, superAdmin, 'user');
    await attributes(nobody.token).expect(403);
  });

  it('lists every resource the conditions know', async () => {
    const res = await t
      .http()
      .get('/api/v1/policies/attributes')
      .set(bearer(rbacAdmin.token))
      .expect(200);
    expect(Object.keys(res.body.resources)).toEqual(
      expect.arrayContaining([
        'users',
        'roles',
        'policies',
        'audit-trail',
        'audit-logs',
      ]),
    );
  });

  it('lists policies with filters, including the protected built-in one', async () => {
    const res = await policies(rbacAdmin.token)
      .list({ effect: 'deny' })
      .expect(200);
    expect(
      res.body.items.every((p: { effect: string }) => p.effect === 'deny'),
    ).toBe(true);
    expect(res.body.items).toContainEqual(
      expect.objectContaining({
        name: 'protect-system-roles',
        isSystem: true,
        enabled: true,
      }),
    );
    const disabled = await policies(rbacAdmin.token)
      .list({ enabled: 'false' })
      .expect(200);
    expect(
      disabled.body.items.every((p: { enabled: boolean }) => !p.enabled),
    ).toBe(true);
  });

  it('keeps built-in policies immutable', async () => {
    const res = await policies(superAdmin)
      .list({ effect: 'deny', limit: '100' })
      .expect(200);
    const builtIn = res.body.items.find(
      (p: { name: string }) => p.name === 'protect-system-roles',
    );
    await policies(superAdmin)
      .update(builtIn.id, { enabled: false })
      .expect(403);
    await policies(superAdmin).remove(builtIn.id).expect(403);
  });

  it('a deny policy overrides role grants until it is disabled or removed', async () => {
    const user = await userWithRole(t, superAdmin, 'user');
    const readSelf = () =>
      t.http().get(`/api/v1/users/${user.id}`).set(bearer(user.token));
    await readSelf().expect(200);

    const policy = await policies(rbacAdmin.token)
      .create({
        name: policyName(),
        effect: 'deny',
        actions: ['users:read'],
        condition: onlyFor(user.id),
      })
      .expect(201);
    await readSelf().expect(403);

    await policies(rbacAdmin.token)
      .update(policy.body.id, { enabled: false })
      .expect(200);
    await readSelf().expect(200);
    await policies(rbacAdmin.token)
      .update(policy.body.id, { enabled: true })
      .expect(200);
    await readSelf().expect(403);
    await policies(rbacAdmin.token).remove(policy.body.id).expect(204);
    await readSelf().expect(200);
  });

  it('a deny policy on a resource attribute filters records', async () => {
    const dept = `hidden-${randomSuffix()}`;
    const viewer = await userWithRole(t, superAdmin, 'auditor');
    const hidden = await userWithRole(t, superAdmin, 'user', {
      department: dept,
    });
    const policy = await policies(rbacAdmin.token)
      .create({
        name: policyName(),
        effect: 'deny',
        actions: ['users:read'],
        condition: {
          all: [
            onlyFor(viewer.id),
            { attr: 'resource.department', op: 'eq', value: dept },
          ],
        },
      })
      .expect(201);
    await t
      .http()
      .get(`/api/v1/users/${hidden.id}`)
      .set(bearer(viewer.token))
      .expect(404);
    const listed = await t
      .http()
      .get('/api/v1/users')
      .query({ department: dept })
      .set(bearer(viewer.token))
      .expect(200);
    expect(listed.body.total).toBe(0);
    const forAdmin = await t
      .http()
      .get('/api/v1/users')
      .query({ department: dept })
      .set(bearer(rbacAdmin.token))
      .expect(200);
    expect(forAdmin.body.total).toBe(1);
    await policies(rbacAdmin.token).remove(policy.body.id).expect(204);
    await t
      .http()
      .get(`/api/v1/users/${hidden.id}`)
      .set(bearer(viewer.token))
      .expect(200);
  });

  it('an allow policy grants access to matching subjects', async () => {
    const user = await userWithRole(t, superAdmin, 'user');
    const readTrail = () =>
      t.http().get('/api/v1/audit-trail').set(bearer(user.token));
    await readTrail().expect(403);
    const policy = await policies(rbacAdmin.token)
      .create({
        name: policyName(),
        effect: 'allow',
        actions: ['audit-trail:read'],
        condition: onlyFor(user.id),
      })
      .expect(201);
    await readTrail().expect(200);
    await policies(rbacAdmin.token).remove(policy.body.id).expect(204);
    await readTrail().expect(403);
  });

  it('only delegates what the actor fully holds', async () => {
    await policies(rbacAdmin.token)
      .create({ name: policyName(), effect: 'allow', actions: ['*'] })
      .expect(403);
    await policies(auditor.token)
      .create({ name: policyName(), effect: 'deny', actions: ['users:read'] })
      .expect(403);
  });

  it.each([
    ['a deny covering policies actions', { effect: 'deny', actions: ['*'] }],
    [
      'a deny on policies:update',
      { effect: 'deny', actions: ['policies:update'] },
    ],
    [
      'fields on a deny',
      { effect: 'deny', actions: ['users:update'], fields: ['email'] },
    ],
    ['an unknown action', { effect: 'deny', actions: ['users:fly'] }],
    ['no actions', { effect: 'deny', actions: [] }],
    [
      'an unknown attribute',
      {
        effect: 'deny',
        actions: ['users:read'],
        condition: { attr: 'subject.salary', op: 'eq', value: 1 },
      },
    ],
    [
      'an unknown operator',
      {
        effect: 'deny',
        actions: ['users:read'],
        condition: { attr: 'subject.id', op: 'like', value: 'x' },
      },
    ],
    [
      'a bad cidr',
      {
        effect: 'deny',
        actions: ['users:read'],
        condition: { attr: 'env.ip', op: 'cidr', value: ['999.0.0.0/8'] },
      },
    ],
    [
      'a resource attribute missing on another action',
      {
        effect: 'deny',
        actions: ['users:read', 'roles:read'],
        condition: { attr: 'resource.department', op: 'eq', value: 'x' },
      },
    ],
    [
      'an unknown key',
      { effect: 'deny', actions: ['users:read'], priority: 1 },
    ],
  ])('refuses %s with 400', async (_label, body) => {
    await policies(superAdmin)
      .create({ name: policyName(), ...body })
      .expect(400);
  });

  it('refuses conditions nested too deep', async () => {
    let condition: Record<string, unknown> = {
      attr: 'subject.mfa',
      op: 'eq',
      value: true,
    };
    for (let i = 0; i < 8; i++) condition = { not: condition };
    await policies(superAdmin)
      .create({
        name: policyName(),
        effect: 'deny',
        actions: ['users:read'],
        condition,
      })
      .expect(400);
  });

  it('refuses duplicate names', async () => {
    const name = policyName();
    const user = await userWithRole(t, superAdmin, 'user');
    const created = await policies(rbacAdmin.token)
      .create({
        name,
        effect: 'deny',
        actions: ['users:delete'],
        condition: onlyFor(user.id),
      })
      .expect(201);
    await policies(rbacAdmin.token)
      .create({
        name,
        effect: 'deny',
        actions: ['users:delete'],
        condition: onlyFor(user.id),
      })
      .expect(409);
    await policies(rbacAdmin.token).remove(created.body.id).expect(204);
  });

  describe('simulate', () => {
    let subject: TestUser;
    let other: TestUser;

    beforeAll(async () => {
      subject = await userWithRole(t, superAdmin, 'user');
      other = await userWithRole(t, superAdmin, 'user');
    });

    it('explains grants on a stored record', async () => {
      const own = await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:update',
          resourceId: subject.id,
        })
        .expect(200);
      expect(own.body).toMatchObject({
        allowed: true,
        reason: 'granted',
        fields: ['firstName', 'lastName'],
      });
      expect(own.body.grantedBy.length).toBeGreaterThan(0);
      expect(own.body.evaluated.subject).toMatchObject({
        id: subject.id,
        roles: ['user'],
      });

      const foreign = await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:update',
          resourceId: other.id,
        })
        .expect(200);
      expect(foreign.body).toMatchObject({
        allowed: false,
        reason: 'no-matching-grant',
      });
    });

    it('reports a route-level conditional decision without a record', async () => {
      const res = await policies(auditor.token)
        .simulate({ userId: subject.id, action: 'users:read' })
        .expect(200);
      expect(res.body).toMatchObject({ allowed: true, conditional: true });
    });

    it('evaluates environment conditions with overrides', async () => {
      const policy = await policies(rbacAdmin.token)
        .create({
          name: policyName(),
          effect: 'deny',
          actions: ['users:read'],
          condition: {
            all: [
              onlyFor(subject.id),
              {
                any: [
                  { attr: 'env.hour', op: 'eq', value: 3 },
                  {
                    not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8'] },
                  },
                ],
              },
            ],
          },
        })
        .expect(201);
      const simulate = (environment: Record<string, unknown>) =>
        policies(auditor.token)
          .simulate({
            userId: subject.id,
            action: 'users:read',
            resourceId: subject.id,
            environment,
          })
          .expect(200);

      try {
        const allowed = await simulate({ hour: 4, ip: '10.1.2.3' });
        expect(allowed.body).toMatchObject({ allowed: true, deniedBy: [] });
        const atThree = await simulate({ hour: 3, ip: '10.1.2.3' });
        expect(atThree.body).toMatchObject({
          allowed: false,
          reason: 'denied-by-policy',
          deniedBy: [`policy:${policy.body.name}`],
        });
        const outside = await simulate({ hour: 4, ip: '8.8.8.8' });
        expect(outside.body).toMatchObject({
          allowed: false,
          reason: 'denied-by-policy',
        });
      } finally {
        await policies(rbacAdmin.token).remove(policy.body.id).expect(204);
      }
    });

    it('applies a rule on the local time of the organization, and simulates another moment', async () => {
      const catalog = await t
        .http()
        .get('/api/v1/policies/attributes')
        .set(bearer(rbacAdmin.token))
        .expect(200);
      const hour = Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: catalog.body.timeZone,
          hourCycle: 'h23',
          hour: '2-digit',
        }).format(new Date()),
      );
      const read = () =>
        t
          .http()
          .get(`/api/v1/users/${subject.id}`)
          .set(bearer(subject.token));
      await read().expect(200);
      const policy = await policies(rbacAdmin.token)
        .create({
          name: policyName(),
          effect: 'deny',
          actions: ['users:read'],
          // Two hours, in case the clock moves on during the test.
          condition: {
            all: [
              onlyFor(subject.id),
              { attr: 'env.localHour', op: 'in', value: [hour, (hour + 1) % 24] },
            ],
          },
        })
        .expect(201);
      const simulate = (environment: Record<string, unknown>) =>
        policies(auditor.token)
          .simulate({
            userId: subject.id,
            action: 'users:read',
            resourceId: subject.id,
            environment,
          })
          .expect(200);
      try {
        expect((await read()).status).not.toBe(200);
        const later = await simulate({ localHour: (hour + 12) % 24, localDay: 1 });
        expect(later.body).toMatchObject({ allowed: true, deniedBy: [] });
        expect(later.body.evaluated.environment).toMatchObject({
          localHour: (hour + 12) % 24,
          localDay: 1,
        });
        const now = await simulate({ localHour: hour });
        expect(now.body).toMatchObject({
          allowed: false,
          deniedBy: [`policy:${policy.body.name}`],
        });
      } finally {
        await policies(rbacAdmin.token).remove(policy.body.id).expect(204);
      }
      await read().expect(200);
    });

    it('accepts ad-hoc resource attributes and rejects unknown ones', async () => {
      const res = await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:read',
          resource: { id: subject.id, department: null },
        })
        .expect(200);
      expect(res.body.allowed).toBe(true);
      await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:read',
          resource: { salary: 1 },
        })
        .expect(400);
      await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:read',
          resourceId: subject.id,
          resource: { id: subject.id },
        })
        .expect(400);
    });

    it('404s for unknown users and records', async () => {
      await policies(auditor.token)
        .simulate({
          userId: '00000000-0000-4000-8000-000000000000',
          action: 'users:read',
        })
        .expect(404);
      await policies(auditor.token)
        .simulate({
          userId: subject.id,
          action: 'users:read',
          resourceId: '00000000-0000-4000-8000-000000000000',
        })
        .expect(404);
    });

    it('is not available to plain users', async () => {
      await policies(subject.token)
        .simulate({ userId: subject.id, action: 'users:read' })
        .expect(403);
    });
  });
});
