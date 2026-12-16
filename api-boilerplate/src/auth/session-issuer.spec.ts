import { AuthenticationEvents, type AuthenticationStorage, type RefreshTokenRecord } from '@nestjs/authentication';
import type { SessionsService } from './sessions/sessions.service.js';
import { SessionIssuer } from './session-issuer.js';

const options = {
  accessToken: { key: 'k'.repeat(40), ttl: '15m' as const, issuer: 'test', audience: 'test', type: 'at+jwt' },
  refreshToken: { ttl: '7d' as const, absoluteTtl: '30d' as const },
};

function setup() {
  const saved: RefreshTokenRecord[] = [];
  const store = {
    saveRefreshToken: vi.fn(async (record: RefreshTokenRecord) => void saved.push(record)),
    getRefreshToken: vi.fn(async (id: string) => saved.find((r) => r.id === id)),
  };
  const sessions = { open: vi.fn(async (_input: unknown) => undefined) };
  const issuer = new SessionIssuer(
    { refreshTokens: store } as unknown as AuthenticationStorage,
    options,
    new AuthenticationEvents(),
    sessions as unknown as SessionsService,
  );
  return { issuer, sessions, saved };
}

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;

describe('SessionIssuer', () => {
  it('opens a session whose id is the sid of the access token and whose family is the refresh family', async () => {
    const { issuer, sessions, saved } = setup();
    const pair = await issuer.issue({ userId: 'u1', firstFactor: 'google', mfaMethod: 'sms', deviceIdHash: 'dev', ip: '8.8.8.8', userAgent: 'UA' });
    const claims = claimsOf(pair.accessToken);
    expect(pair).toMatchObject({ tokenType: 'Bearer', refreshToken: expect.any(String), expiresIn: 900 });
    expect(claims).toMatchObject({ sub: 'u1', did: 'dev', mfa_via: 'sms', amr: ['sso'] });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.claims).toMatchObject({ sid: claims.sid });
    expect(sessions.open).toHaveBeenCalledWith({
      id: claims.sid,
      familyId: saved[0]!.familyId,
      userId: 'u1',
      deviceIdHash: 'dev',
      ip: '8.8.8.8',
      userAgent: 'UA',
      authMethod: 'google',
      mfaMethod: 'sms',
      clientId: null,
      expiresAt: saved[0]!.expiresAt,
    });
  });

  it('records the single sign-on app a session is issued to', async () => {
    const { issuer, sessions } = setup();
    await issuer.issue({ userId: 'u1', firstFactor: 'sso', clientId: 'app-1', claims: { client_id: 'app-1' } });
    expect(sessions.open).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'app-1' }));
  });

  it('fills what the caller did not know with null', async () => {
    const { issuer, sessions } = setup();
    await issuer.issue({ userId: 'u1', firstFactor: 'password' });
    expect(sessions.open).toHaveBeenCalledWith(expect.objectContaining({ deviceIdHash: null, ip: null, userAgent: null, mfaMethod: null, authMethod: 'password' }));
  });

  it('gives every sign-in its own session id', async () => {
    const { issuer } = setup();
    const a = claimsOf((await issuer.issue({ userId: 'u1', firstFactor: 'password' })).accessToken).sid;
    const b = claimsOf((await issuer.issue({ userId: 'u1', firstFactor: 'password' })).accessToken).sid;
    expect(a).not.toBe(b);
  });

  it('does not hand out tokens when the session cannot be recorded', async () => {
    const { issuer, sessions } = setup();
    sessions.open.mockRejectedValueOnce(new Error('db down'));
    await expect(issuer.issue({ userId: 'u1', firstFactor: 'password' })).rejects.toThrow('db down');
  });
});
