import type { AuthenticationRegistry, JwtClaims } from '@nestjs/authentication';
import type { AuthUserLoader, LoadedUser } from './auth-user.loader.js';
import type { AuthUser } from './auth-user.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';
import type { SessionsService } from './sessions/sessions.service.js';

const user = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  id: 'u1',
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Reyes',
  department: null,
  status: 'active',
  roles: [],
  level: 0,
  isSuperAdmin: false,
  grants: [],
  mfa: false,
  ...overrides,
});

function setup(loaded: LoadedUser | null) {
  const load = vi.fn(async (_id: string, mfa = false) => (loaded ? { ...loaded, user: { ...loaded.user, mfa } } : null));
  const registry = { registerProvider: vi.fn() };
  const sessions = { isEnded: vi.fn(async () => false), touch: vi.fn(async () => undefined) };
  const provider = new JwtAuthProvider(
    { load } as unknown as AuthUserLoader,
    sessions as unknown as SessionsService,
    registry as unknown as AuthenticationRegistry,
  );
  const validate = (claims: JwtClaims) => (provider as unknown as { validate(c: JwtClaims): Promise<AuthUser | null> }).validate(claims);
  return { provider, registry, load, sessions, validate };
}

const now = Math.floor(Date.now() / 1000);

describe('JwtAuthProvider', () => {
  it('registers itself', () => {
    const { provider, registry } = setup(null);
    expect(registry.registerProvider).toHaveBeenCalledWith(provider);
  });

  it('loads the active user', async () => {
    const { validate, load } = setup({ user: user(), sessionsValidAfter: null });
    await expect(validate({ sub: 'u1', iat: now })).resolves.toMatchObject({ id: 'u1', mfa: false });
    expect(load).toHaveBeenCalledWith('u1', false);
  });

  it.each([
    ['missing sub', { iat: now }],
    ['numeric sub', { sub: 42, iat: now }],
    ['missing iat', { sub: 'u1' }],
    ['string iat', { sub: 'u1', iat: String(now) }],
  ])('rejects tokens with %s', async (_, claims) => {
    const { validate, load } = setup({ user: user(), sessionsValidAfter: null });
    await expect(validate(claims as JwtClaims)).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('rejects unknown users', async () => {
    await expect(setup(null).validate({ sub: 'gone', iat: now })).resolves.toBeNull();
  });

  it.each(['suspended', 'pending'] as const)('rejects %s users', async (status) => {
    await expect(setup({ user: user({ status }), sessionsValidAfter: null }).validate({ sub: 'u1', iat: now })).resolves.toBeNull();
  });

  it('rejects tokens issued before the sessions were revoked', async () => {
    const revokedAt = new Date((now - 10) * 1000 + 500);
    const { validate } = setup({ user: user(), sessionsValidAfter: revokedAt });
    await expect(validate({ sub: 'u1', iat: now - 11 })).resolves.toBeNull();
    await expect(validate({ sub: 'u1', iat: now - 10 })).resolves.toBeNull();
    await expect(validate({ sub: 'u1', iat: now })).resolves.not.toBeNull();
  });

  it('compares the millisecond issue time against a revocation in the same second', async () => {
    const revokedAt = new Date((now - 10) * 1000 + 500);
    const { validate } = setup({ user: user(), sessionsValidAfter: revokedAt });
    await expect(validate({ sub: 'u1', iat: now - 10, iat_ms: (now - 10) * 1000 + 499 })).resolves.toBeNull();
    await expect(validate({ sub: 'u1', iat: now - 10, iat_ms: (now - 10) * 1000 + 500 })).resolves.not.toBeNull();
    await expect(validate({ sub: 'u1', iat: now - 10, iat_ms: (now - 10) * 1000 + 900 })).resolves.not.toBeNull();
  });

  it.each([
    [['pwd', 'otp'], true],
    [['mfa'], true],
    [['hwk'], true],
    [['pwd'], false],
    ['otp', false],
    [undefined, false],
  ])('derives mfa from amr %j', async (amr, mfa) => {
    const { validate, load } = setup({ user: user(), sessionsValidAfter: null });
    const result = await validate({ sub: 'u1', iat: now, ...(amr === undefined ? {} : { amr }) } as JwtClaims);
    expect(result?.mfa).toBe(mfa);
    expect(load).toHaveBeenCalledWith('u1', mfa);
  });

  describe('tokens issued to single sign-on apps', () => {
    it('accepts one with the api scope and marks the user with the app', async () => {
      const { validate } = setup({ user: user(), sessionsValidAfter: null });
      await expect(validate({ sub: 'u1', iat: now, client_id: 'app1', scope: 'openid api', sid: 's1' })).resolves.toMatchObject({
        id: 'u1',
        clientId: 'app1',
        sessionId: 's1',
      });
    });

    it.each([
      ['without the api scope', { client_id: 'app1', scope: 'openid profile email' }],
      ['without any scope', { client_id: 'app1' }],
      ['with a scope that only contains api as a substring', { client_id: 'app1', scope: 'openid apis' }],
      ['with a non-string client_id', { client_id: 42, scope: 'api' }],
    ])('refuses one %s, before loading the user', async (_, claims) => {
      const { validate, load } = setup({ user: user(), sessionsValidAfter: null });
      await expect(validate({ sub: 'u1', iat: now, ...claims } as JwtClaims)).resolves.toBeNull();
      expect(load).not.toHaveBeenCalled();
    });

    it('leaves tokens of this app without a clientId', async () => {
      const result = await setup({ user: user(), sessionsValidAfter: null }).validate({ sub: 'u1', iat: now });
      expect(result).not.toHaveProperty('clientId');
    });
  });

  describe('sessions', () => {
    it('refuses the token of an ended session with session_terminated', async () => {
      const { validate, sessions } = setup({ user: user(), sessionsValidAfter: null });
      sessions.isEnded.mockResolvedValueOnce(true);
      await expect(validate({ sub: 'u1', iat: now, sid: 's1' })).rejects.toMatchObject({ code: 'session_terminated', status: 401 });
      expect(sessions.isEnded).toHaveBeenCalledWith('s1', 'u1');
      expect(sessions.touch).not.toHaveBeenCalled();
    });

    it('records a sign of life for a live session', async () => {
      const { validate, sessions } = setup({ user: user(), sessionsValidAfter: null });
      await expect(validate({ sub: 'u1', iat: now, sid: 's1' })).resolves.toMatchObject({ sessionId: 's1' });
      expect(sessions.touch).toHaveBeenCalledWith('s1');
    });

    it('does not look a token without a session id up', async () => {
      const { validate, sessions } = setup({ user: user(), sessionsValidAfter: null });
      await validate({ sub: 'u1', iat: now });
      expect(sessions.isEnded).not.toHaveBeenCalled();
    });

    it('checks the revocation time before the session', async () => {
      const { validate, sessions } = setup({ user: user(), sessionsValidAfter: new Date((now + 10) * 1000) });
      await expect(validate({ sub: 'u1', iat: now, sid: 's1' })).resolves.toBeNull();
      expect(sessions.isEnded).not.toHaveBeenCalled();
    });
  });

  it('sends a Bearer challenge', () => {
    expect(setup(null).provider.challenge()).toBe('Bearer realm="api"');
  });
});
