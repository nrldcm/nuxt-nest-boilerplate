import type { ConfigService } from '@nestjs/config';
import { JwtSigner } from '@nestjs/authentication';
import type { Request, Response } from 'express';
import type { AuthUserLoader } from '../auth/auth-user.loader.js';
import type { Env } from '../config/env.js';
import { MaintenanceException, MaintenanceService } from './maintenance.service.js';
import type { MaintenanceState, SettingsService } from './settings.service.js';

const SECRET = 'm'.repeat(48);
const config = { get: (key: string) => ({ JWT_ACCESS_SECRET: SECRET, JWT_ISSUER: 'iss', JWT_AUDIENCE: 'aud' })[key] } as unknown as ConfigService<Env, true>;
const signer = new JwtSigner({ key: SECRET, alg: 'HS256', issuer: 'iss', audience: 'aud', type: 'at+jwt', ttl: '5m' });

function setup(state: Partial<MaintenanceState> = {}, roles: string[] = []) {
  const full: MaintenanceState = { active: true, message: 'Upgrading', endsAt: null, allowRoles: ['super_admin'], ...state };
  const settings = { maintenance: vi.fn(async () => full) };
  const loader = { load: vi.fn(async () => ({ user: { status: 'active', roles: roles.map((name) => ({ name })) } })) };
  const service = new MaintenanceService(settings as unknown as SettingsService, loader as unknown as AuthUserLoader, config);
  return { service, settings, loader };
}

async function run(service: MaintenanceService, request: { method?: string; path: string; authorization?: string }) {
  const req = { method: request.method ?? 'GET', path: request.path, header: (name: string) => (name === 'authorization' ? request.authorization : undefined) } as unknown as Request;
  const headers: Record<string, string> = {};
  let status = 0;
  let body: Record<string, unknown> | undefined;
  const res = {
    setHeader: (k: string, v: string) => void (headers[k] = v),
    status(code: number) {
      status = code;
      return this;
    },
    json(value: Record<string, unknown>) {
      body = value;
    },
  } as unknown as Response;
  const outcome = await new Promise<'next' | 'blocked'>((resolve) => {
    const original = res.json.bind(res);
    res.json = ((value: Record<string, unknown>) => {
      original(value);
      resolve('blocked');
      return res;
    }) as Response['json'];
    service.middleware()(req, res, () => resolve('next'));
  });
  return { outcome, status, body, headers };
}

describe('MaintenanceService', () => {
  it.each([
    ['GET', '/api/health'],
    ['GET', '/api/health/ready'],
    ['GET', '/api/metrics'],
    ['GET', '/api/v1/status'],
    ['POST', '/api/v1/auth/login'],
    ['POST', '/api/v1/auth/refresh'],
    ['POST', '/api/v1/auth/mfa/challenge'],
    ['POST', '/api/v1/auth/mfa/verify'],
    ['GET', '/api/v1/auth/oauth/google/callback'],
    ['OPTIONS', '/api/v1/users'],
  ])('keeps %s %s reachable', (method, path) => {
    expect(setup().service.isExempt(method, path)).toBe(true);
  });

  it.each([
    ['GET', '/api/v1/users'],
    ['POST', '/api/v1/auth/change-password'],
    ['POST', '/api/v1/status'],
    ['GET', '/api/v1/statusx'],
  ])('blocks %s %s', (method, path) => {
    expect(setup().service.isExempt(method, path)).toBe(false);
  });

  it('answers 503 maintenance with Retry-After for callers outside allowRoles', async () => {
    const { service } = setup({ endsAt: new Date(Date.now() + 600_000).toISOString() });
    const result = await run(service, { path: '/api/v1/users' });
    expect(result.outcome).toBe('blocked');
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ errorCode: 'maintenance', message: 'Upgrading' });
    expect(Number(result.headers['Retry-After'])).toBeGreaterThan(590);
  });

  it('lets a caller with an allowed role through', async () => {
    const { service } = setup({}, ['super_admin']);
    const token = await signer.sign({ sub: 'u1' });
    expect((await run(service, { path: '/api/v1/users', authorization: `Bearer ${token}` })).outcome).toBe('next');
  });

  it('blocks a caller whose roles are not allowed, or a bad token', async () => {
    const { service } = setup({}, ['viewer']);
    const token = await signer.sign({ sub: 'u1' });
    expect((await run(service, { path: '/api/v1/users', authorization: `Bearer ${token}` })).outcome).toBe('blocked');
    expect((await run(service, { path: '/api/v1/users', authorization: 'Bearer nonsense' })).outcome).toBe('blocked');
  });

  it('does nothing while maintenance is off', async () => {
    const { service } = setup({ active: false });
    expect((await run(service, { path: '/api/v1/users' })).outcome).toBe('next');
  });

  it('ignores paths outside /api', async () => {
    expect((await run(setup().service, { path: '/docs' })).outcome).toBe('next');
  });

  it('refuses sign-in pipelines for users outside allowRoles only while active', async () => {
    const { service } = setup();
    await expect(service.assertUserAllowed(['viewer'])).rejects.toBeInstanceOf(MaintenanceException);
    await expect(service.assertUserAllowed(['super_admin'])).resolves.toBeUndefined();
    await expect(setup({ active: false }).service.assertUserAllowed(['viewer'])).resolves.toBeUndefined();
  });
});
