import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service.js';
import { UserEntity } from '../../users/entities/user.entity.js';
import type { AuthUser } from '../auth-user.js';
import type { FeaturePort, FirstFactorPort, StepUpPort } from '../identity-ports.js';
import type { SignupService } from '../signup.service.js';
import { OAuthStateEntity, UserIdentityEntity } from './entities/oauth.entities.js';
import { decryptSecret, pkceChallenge, sha256Hex } from './oauth-crypto.js';
import { OAuthProviderError, type OAuthProvider, type OAuthProviderClient, type ProviderCredentials, type SocialProfile } from './oauth.providers.js';
import { LinkRequiredException, OAuthService, type OAuthSettings } from './oauth.service.js';

const REDIRECT = 'https://app.example.com/auth/callback';
const KEY = 'test-encryption-key-0123456789-0123456789';
const DEVICE = { deviceId: 'dev-1', ip: '127.0.0.1', userAgent: 'vitest' };

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

class FakeRepo {
  rows: Row[] = [];
  insert = vi.fn(async (row: Row) => void this.rows.push({ ...row }));
  delete = vi.fn(async (where: Row) => void (this.rows = this.rows.filter((r) => !matches(r, where) || Object.values(where).some((v) => typeof v === 'object'))));
  findOneBy = vi.fn(async (where: Row) => this.rows.find((r) => matches(r, where)) ?? null);
  existsBy = vi.fn(async (where: Row) => this.rows.some((r) => matches(r, where)));
  countBy = vi.fn(async (where: Row) => this.rows.filter((r) => matches(r, where)).length);
  find = vi.fn(async ({ where }: { where: Row }) => this.rows.filter((r) => matches(r, where)));
  update = vi.fn(async (where: Row, values: Row) => {
    for (const row of this.rows.filter((r) => matches(r, where))) Object.assign(row, values);
  });
}

class FakeStates extends FakeRepo {
  createQueryBuilder() {
    const params: Row = {};
    let values: Row = {};
    const builder = {
      update: () => builder,
      set: (v: Row) => ((values = v), builder),
      where: (_: string, p: Row) => (Object.assign(params, p), builder),
      andWhere: (_: string, p?: Row) => (Object.assign(params, p ?? {}), builder),
      updateEntity: () => builder,
      execute: async () => {
        const row = this.rows.find(
          (r) => r.stateHash === params.hash && r.provider === params.provider && r.usedAt === null && r.expiresAt > params.now,
        );
        if (row) Object.assign(row, values);
        return { affected: row ? 1 : 0 };
      },
    };
    return builder;
  }
}

class FakeUsers extends FakeRepo {
  createQueryBuilder() {
    const params: Row = {};
    const builder = {
      addSelect: () => builder,
      where: (_: string, p: Row) => (Object.assign(params, p), builder),
      getOneOrFail: async () => this.rows.find((r) => r.id === params.id)!,
    };
    return builder;
  }
}

function setup(options: { profile?: SocialProfile | Error; credentials?: Partial<Record<OAuthProvider, ProviderCredentials>> } = {}) {
  const repos = new Map<unknown, FakeRepo>([
    [OAuthStateEntity, new FakeStates()],
    [UserIdentityEntity, new FakeRepo()],
    [UserEntity, new FakeUsers()],
  ]);
  const manager = { getRepository: (entity: unknown) => repos.get(entity)! };
  const dataSource = {
    ...manager,
    transaction: async (callback: (m: typeof manager) => Promise<unknown>) => callback(manager),
  } as unknown as DataSource;
  const audit = { record: vi.fn(async (_entry: unknown, _manager?: unknown) => undefined) };
  const features = { assertEnabled: vi.fn(async (_key: string) => undefined), isEnabled: vi.fn(async (_key: string) => true) };
  const firstFactor = { complete: vi.fn(async (..._args: unknown[]) => ({ accessToken: 'at' })) };
  const stepUp = { assert: vi.fn(async (..._args: unknown[]) => undefined) };
  const signup = { createSocialUser: vi.fn(async (..._args: unknown[]) => undefined) };
  const exchange = vi.fn(async (..._args: unknown[]): Promise<SocialProfile> => {
    if (options.profile instanceof Error) throw options.profile;
    return options.profile ?? { subject: 'sub-1', email: 'new@example.com', emailVerified: true, firstName: 'New', lastName: 'Person' };
  });
  const client: OAuthProviderClient = {
    authorizationUrl: ({ state, codeChallenge, nonce }) => `https://idp.example.com/auth?state=${state}&challenge=${codeChallenge}&nonce=${nonce}`,
    exchange,
  };
  class TestService extends OAuthService {
    protected override settings(): OAuthSettings {
      return {
        redirectUris: [REDIRECT],
        encryptionKey: KEY,
        credentials: options.credentials ?? { google: { clientId: 'g', clientSecret: 's' }, facebook: { clientId: 'f', clientSecret: 's' } },
      };
    }
    protected override createClient() {
      return client;
    }
  }
  const service = new TestService(
    dataSource,
    audit as unknown as AuditService,
    features as unknown as FeaturePort,
    firstFactor as unknown as FirstFactorPort,
    stepUp as unknown as StepUpPort,
    signup as unknown as SignupService,
  );
  return {
    service,
    states: repos.get(OAuthStateEntity) as FakeStates,
    identities: repos.get(UserIdentityEntity)!,
    users: repos.get(UserEntity) as FakeUsers,
    audit,
    features,
    firstFactor,
    stepUp,
    signup,
    exchange,
  };
}

const user = (overrides: Row = {}) => ({ id: 'user-1', email: 'known@example.com', status: 'active', lockedUntil: null, passwordHash: 'hash', ...overrides });
const actor = { id: 'user-1' } as AuthUser;

async function startAndGetState(ctx: ReturnType<typeof setup>, provider: OAuthProvider = 'google', intent: 'login' | 'link' = 'login', who: AuthUser | null = null) {
  const { authorizationUrl } = await ctx.service.start(provider, { redirectUri: REDIRECT, intent }, who, 'step-up-token');
  return new URL(authorizationUrl).searchParams.get('state')!;
}

describe('OAuthService.start', () => {
  it('stores only the hash of the state and an encrypted PKCE verifier', async () => {
    const ctx = setup();
    const { authorizationUrl } = await ctx.service.start('google', { redirectUri: REDIRECT, intent: 'login' }, null, undefined);
    const url = new URL(authorizationUrl);
    const state = url.searchParams.get('state')!;
    const [row] = ctx.states.rows;
    expect(Buffer.from(state, 'base64url')).toHaveLength(32);
    expect(row!.stateHash).toBe(sha256Hex(state));
    expect(JSON.stringify(row)).not.toContain(state);
    const verifier = decryptSecret(row!.codeVerifier, KEY);
    expect(verifier).not.toBe(row!.codeVerifier);
    expect(url.searchParams.get('challenge')).toBe(pkceChallenge(verifier));
    expect(row!.nonce).toBeTruthy();
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(600_000);
  });

  it('gives Facebook no nonce', async () => {
    const ctx = setup();
    await ctx.service.start('facebook', { redirectUri: REDIRECT, intent: 'login' }, null, undefined);
    expect(ctx.states.rows[0]!.nonce).toBeNull();
  });

  it('only accepts exact redirect URIs from the allow-list', async () => {
    const ctx = setup();
    for (const redirectUri of [`${REDIRECT}/`, `${REDIRECT}?x=1`, 'https://evil.example.com/auth/callback', REDIRECT.replace('https', 'http')]) {
      await expect(ctx.service.start('google', { redirectUri, intent: 'login' }, null, undefined)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(ctx.states.rows).toHaveLength(0);
  });

  it('answers 404 for a provider without credentials and honors the feature switch', async () => {
    const ctx = setup({ credentials: { google: { clientId: 'g', clientSecret: 's' } } });
    await expect(ctx.service.start('facebook', { redirectUri: REDIRECT, intent: 'login' }, null, undefined)).rejects.toBeInstanceOf(NotFoundException);
    await ctx.service.start('google', { redirectUri: REDIRECT, intent: 'login' }, null, undefined);
    expect(ctx.features.assertEnabled).toHaveBeenCalledWith('auth.social.google');
  });

  it('lists only providers that are configured and switched on', async () => {
    const ctx = setup();
    ctx.features.isEnabled.mockImplementation(async (key: string) => key !== 'auth.social.facebook');
    await expect(ctx.service.enabledProviders()).resolves.toEqual(['google']);
  });

  it('needs a signed-in user and a step-up for the link intent', async () => {
    const ctx = setup();
    await expect(ctx.service.start('google', { redirectUri: REDIRECT, intent: 'link' }, null, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await ctx.service.start('google', { redirectUri: REDIRECT, intent: 'link' }, actor, 'tok');
    expect(ctx.stepUp.assert).toHaveBeenCalledWith(actor, 'tok', 'sensitive');
    expect(ctx.states.rows[0]!.userId).toBe('user-1');
  });

  it('does not store a state when the step-up fails', async () => {
    const ctx = setup();
    ctx.stepUp.assert.mockRejectedValue(new Error('step_up_required'));
    await expect(ctx.service.start('google', { redirectUri: REDIRECT, intent: 'link' }, actor, undefined)).rejects.toThrow('step_up_required');
    expect(ctx.states.rows).toHaveLength(0);
  });
});

describe('OAuthService.callback', () => {
  it('uses the stored redirect URI, nonce and verifier for the exchange', async () => {
    const ctx = setup();
    const state = await startAndGetState(ctx);
    await ctx.service.callback('google', { code: 'c', state }, DEVICE).catch(() => undefined);
    expect(ctx.exchange).toHaveBeenCalledWith({
      code: 'c',
      redirectUri: REDIRECT,
      codeVerifier: decryptSecret(ctx.states.rows[0]!.codeVerifier, KEY),
      nonce: ctx.states.rows[0]!.nonce,
    });
  });

  it('rejects a replayed state', async () => {
    const ctx = setup();
    const state = await startAndGetState(ctx);
    await ctx.service.callback('google', { code: 'c', state }, DEVICE);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });
    expect(ctx.exchange).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown, expired or other-provider state without calling the provider', async () => {
    const ctx = setup();
    await expect(ctx.service.callback('google', { code: 'c', state: 'x'.repeat(43) }, DEVICE)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });

    const expired = await startAndGetState(ctx);
    ctx.states.rows[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(ctx.service.callback('google', { code: 'c', state: expired }, DEVICE)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });

    const other = await startAndGetState(ctx, 'facebook');
    await expect(ctx.service.callback('google', { code: 'c', state: other }, DEVICE)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });
    expect(ctx.exchange).not.toHaveBeenCalled();
  });

  it('burns the state even when the provider exchange fails', async () => {
    const ctx = setup({ profile: new OAuthProviderError('nonce mismatch') });
    const state = await startAndGetState(ctx);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).rejects.toBeInstanceOf(UnauthorizedException);
    ctx.exchange.mockResolvedValue({ subject: 's', email: null, emailVerified: false, firstName: null, lastName: null });
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).rejects.toMatchObject({ response: { errorCode: 'invalid_token' } });
  });

  it('continues a known identity in the shared login pipeline', async () => {
    const ctx = setup({ profile: { subject: 'sub-9', email: 'known@example.com', emailVerified: true, firstName: null, lastName: null } });
    ctx.users.rows.push(user());
    ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google', subject: 'sub-9', lastUsedAt: null });
    const state = await startAndGetState(ctx);
    const outcome = await ctx.service.callback('google', { code: 'c', state }, DEVICE);
    expect(outcome).toEqual({ kind: 'login', result: { accessToken: 'at' } });
    expect(ctx.firstFactor.complete).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), DEVICE, 'google');
    expect(ctx.identities.rows[0]!.lastUsedAt).toBeInstanceOf(Date);
  });

  it('keeps a pending user pending and never reaches the login pipeline', async () => {
    const ctx = setup({ profile: { subject: 'sub-9', email: 'known@example.com', emailVerified: true, firstName: null, lastName: null } });
    ctx.users.rows.push(user({ status: 'pending' }));
    ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google', subject: 'sub-9' });
    const state = await startAndGetState(ctx);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).resolves.toEqual({ kind: 'pending_approval' });
    expect(ctx.firstFactor.complete).not.toHaveBeenCalled();
  });

  it('refuses suspended and locked users', async () => {
    for (const overrides of [{ status: 'suspended' }, { lockedUntil: new Date(Date.now() + 60_000) }]) {
      const ctx = setup({ profile: { subject: 'sub-9', email: 'a@example.com', emailVerified: true, firstName: null, lastName: null } });
      ctx.users.rows.push(user(overrides));
      ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google', subject: 'sub-9' });
      const state = await startAndGetState(ctx);
      await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(ctx.firstFactor.complete).not.toHaveBeenCalled();
    }
  });

  it('never auto-links: a verified email that belongs to a user answers link_required', async () => {
    const ctx = setup({ profile: { subject: 'sub-new', email: 'known@example.com', emailVerified: true, firstName: 'K', lastName: 'U' } });
    ctx.users.rows.push(user());
    const state = await startAndGetState(ctx);
    const error = await ctx.service.callback('google', { code: 'c', state }, DEVICE).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinkRequiredException);
    expect((error as LinkRequiredException).getStatus()).toBe(409);
    expect((error as LinkRequiredException).getResponse()).toMatchObject({ errorCode: 'link_required' });
    expect(ctx.identities.insert).not.toHaveBeenCalled();
    expect(ctx.signup.createSocialUser).not.toHaveBeenCalled();
    expect(ctx.firstFactor.complete).not.toHaveBeenCalled();
  });

  it('treats an unverified provider email like a new sign-up, revealing and touching nothing', async () => {
    const ctx = setup({ profile: { subject: 'sub-new', email: 'known@example.com', emailVerified: false, firstName: 'K', lastName: 'U' } });
    ctx.users.rows.push(user());
    const state = await startAndGetState(ctx);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).resolves.toEqual({ kind: 'pending_approval' });
    expect(ctx.identities.insert).not.toHaveBeenCalled();
    expect(ctx.signup.createSocialUser).not.toHaveBeenCalled();
  });

  it('creates a pending social sign-up for an unknown identity and email', async () => {
    const ctx = setup();
    const state = await startAndGetState(ctx);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).resolves.toEqual({ kind: 'pending_approval' });
    expect(ctx.signup.createSocialUser).toHaveBeenCalledWith('google', expect.objectContaining({ email: 'new@example.com', emailVerified: true }));
    expect(ctx.firstFactor.complete).not.toHaveBeenCalled();
  });

  it('refuses a profile without an email', async () => {
    const ctx = setup({ profile: { subject: 'sub-new', email: null, emailVerified: false, firstName: null, lastName: null } });
    const state = await startAndGetState(ctx, 'facebook');
    await expect(ctx.service.callback('facebook', { code: 'c', state }, DEVICE)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('links an identity to the user stored in the state and audits it', async () => {
    const ctx = setup();
    const state = await startAndGetState(ctx, 'google', 'link', actor);
    const outcome = await ctx.service.callback('google', { code: 'c', state }, DEVICE);
    expect(outcome).toMatchObject({ kind: 'linked', identity: { provider: 'google', email: 'new@example.com' } });
    expect(ctx.identities.rows[0]).toMatchObject({ userId: 'user-1', provider: 'google', subject: 'sub-1' });
    expect(ctx.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:identity-link', resourceType: 'users', resourceId: 'user-1' }));
  });

  it('refuses to link an account that belongs to someone else, or a second one of the same provider', async () => {
    const ctx = setup();
    ctx.identities.rows.push({ id: 'i9', userId: 'other', provider: 'google', subject: 'sub-1' });
    const state = await startAndGetState(ctx, 'google', 'link', actor);
    await expect(ctx.service.callback('google', { code: 'c', state }, DEVICE)).rejects.toBeInstanceOf(ConflictException);

    const second = setup();
    second.identities.rows.push({ id: 'i2', userId: 'user-1', provider: 'google', subject: 'another' });
    const next = await startAndGetState(second, 'google', 'link', actor);
    await expect(second.service.callback('google', { code: 'c', state: next }, DEVICE)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('OAuthService.unlink', () => {
  it('unlinks one of several sign-in methods and audits it', async () => {
    const ctx = setup();
    ctx.users.rows.push(user({ passwordHash: null }));
    ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google' }, { id: 'i2', userId: 'user-1', provider: 'facebook' });
    await ctx.service.unlink(actor, 'i1');
    expect(ctx.identities.rows.map((r) => r.id)).toEqual(['i2']);
    expect(ctx.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:identity-unlink', resourceId: 'user-1' }), expect.anything());
  });

  it('unlinks the last identity when a password exists', async () => {
    const ctx = setup();
    ctx.users.rows.push(user());
    ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google' });
    await ctx.service.unlink(actor, 'i1');
    expect(ctx.identities.rows).toHaveLength(0);
  });

  it('refuses to remove the only way to sign in', async () => {
    const ctx = setup();
    ctx.users.rows.push(user({ passwordHash: null }));
    ctx.identities.rows.push({ id: 'i1', userId: 'user-1', provider: 'google' });
    await expect(ctx.service.unlink(actor, 'i1')).rejects.toBeInstanceOf(ConflictException);
    expect(ctx.identities.rows).toHaveLength(1);
  });

  it('answers 404 for another user\'s identity', async () => {
    const ctx = setup();
    ctx.users.rows.push(user());
    ctx.identities.rows.push({ id: 'i1', userId: 'someone-else', provider: 'google' });
    await expect(ctx.service.unlink(actor, 'i1')).rejects.toBeInstanceOf(NotFoundException);
  });
});
