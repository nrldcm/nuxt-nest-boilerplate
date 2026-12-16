import { createHash } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { QueryFailedError, type DataSource } from 'typeorm';
import { SoftwareAuthenticator } from '../../../test/api/software-authenticator.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { ApiException } from '../../common/http/api-exception.js';
import type { Env } from '../../config/env.js';
import { UserEntity } from '../../users/entities/user.entity.js';
import type { AuthUser } from '../auth-user.js';
import { UserIdentityEntity } from '../oauth/entities/oauth.entities.js';
import { PasskeyChallengeEntity, PasskeyEntity } from './passkey.entities.js';
import { MAX_PASSKEYS_PER_USER, PASSKEY_CHALLENGE_TTL_SECONDS, PasskeysService } from './passkeys.service.js';

type Row = Record<string, any>;

/** The few query shapes PasskeysService uses, applied to rows in memory. */
class Table {
  rows: Row[] = [];
  private test(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => {
      if (wanted && typeof wanted === 'object' && !(wanted instanceof Date)) {
        if (wanted.type === 'lessThan') return row[key] < wanted.value;
        return true;
      }
      return row[key] === wanted;
    });
  }
  insert = async (row: Row) => {
    if ('credentialId' in row && this.rows.some((r) => r.credentialId === row.credentialId)) {
      throw Object.assign(new QueryFailedError('INSERT', [], new Error('duplicate key value violates unique constraint')), { driverError: { code: '23505' } });
    }
    this.rows.push({ ...row });
  };
  find = async ({ where = {}, order, take }: { where?: Row; order?: Row; take?: number } = {}) => {
    const found = this.rows.filter((r) => this.test(r, where));
    const [key, direction] = Object.entries(order ?? {})[0] ?? [];
    if (key) found.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (direction === 'DESC' ? -1 : 1));
    return found.slice(0, take ?? found.length).map((r) => ({ ...r }));
  };
  findOneBy = async (where: Row) => (await this.find({ where }))[0] ?? null;
  countBy = async (where: Row) => (await this.find({ where })).length;
  delete = async (where: Row) => {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !this.test(r, where));
    return { affected: before - this.rows.length };
  };
  update = async (where: Row, values: Row) => {
    const hit = this.rows.filter((r) => this.test(r, where));
    for (const row of hit) Object.assign(row, values);
    return { affected: hit.length };
  };
  createQueryBuilder = () => {
    let values: Row = {};
    let params: Row = {};
    const qb = {
      update: () => qb,
      set: (v: Row) => ((values = v), qb),
      where: (_sql: string, p: Row) => ((params = p), qb),
      updateEntity: () => qb,
      execute: async () => {
        const hit = this.rows.filter((r) => r.id === params.id && r.counter === params.counter);
        for (const row of hit) Object.assign(row, values);
        return { affected: hit.length };
      },
    };
    return qb;
  };
}

const NOW = new Date('2026-01-01T12:00:00.000Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const ENV: Record<string, unknown> = { NODE_ENV: 'test', WEB_BASE_URL: 'http://localhost:3001', MFA_ISSUER: 'Test app', WEBAUTHN_ORIGINS: [] };

function setup(env: Record<string, unknown> = {}, account: { password?: boolean; identities?: number } = {}) {
  const passkeys = new Table();
  const challenges = new Table();
  const users = { createQueryBuilder: () => ({ addSelect: () => ({ where: () => ({ getOne: async () => ({ passwordHash: account.password === false ? null : 'hash' }) }) }) }) };
  const identities = { countBy: async () => account.identities ?? 0 };
  const dataSource = {
    getRepository: (entity: unknown) => (entity === PasskeyEntity ? passkeys : entity === UserEntity ? users : entity === UserIdentityEntity ? identities : challenges),
  } as unknown as DataSource;
  const audit = { record: vi.fn(async (_entry: Record<string, any>) => undefined) };
  const config = { get: (key: string) => ({ ...ENV, ...env })[key] } as unknown as ConfigService<Env, true>;
  const service = new PasskeysService(dataSource, audit as unknown as AuditService, config);
  const user = { id: 'u1', email: 'ana@example.com', firstName: 'Ana', lastName: 'Cruz', sessionId: 's1' } as AuthUser & { email: string };

  /** Adds a passkey the way the browser would. */
  async function register(authenticator = new SoftwareAuthenticator(), who = user, ceremony: object = {}, name?: string) {
    const options = await service.registrationOptions(who, 'Ana Cruz', NOW);
    const view = await service.finishRegistration(who, name, authenticator.create(options, ceremony) as never, NOW);
    return { options, view, authenticator };
  }
  return { service, passkeys, challenges, audit, user, register };
}

const failure = async (promise: Promise<unknown>): Promise<{ status: number; errorCode: string }> => {
  try {
    await promise;
  } catch (error) {
    const body = (error as ApiException).getResponse() as { errorCode: string };
    return { status: (error as ApiException).getStatus(), errorCode: body.errorCode };
  }
  throw new Error('expected a failure');
};

describe('PasskeysService: adding a passkey', () => {
  it('asks the device for a discoverable passkey on the configured domain, with an opaque user handle', async () => {
    const t = setup();
    const options = await t.service.registrationOptions(t.user, 'Ana Cruz', NOW);
    expect(options).toMatchObject({ rp: { id: 'localhost', name: 'Test app' }, attestation: 'none', user: { name: 'ana@example.com', displayName: 'Ana Cruz' }, authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' } });
    const handle = Buffer.from(options.user.id, 'base64url');
    expect(handle).toHaveLength(32);
    expect(handle.toString('utf8')).not.toContain('u1');
    expect(options.user.id).not.toBe(createHash('sha256').update('u1').digest('base64url'));
    expect(options.timeout).toBe(PASSKEY_CHALLENGE_TTL_SECONDS * 1000);
    expect(t.challenges.rows).toEqual([expect.objectContaining({ purpose: 'register', binding: 's1', userId: 'u1', challenge: options.challenge, userHandle: options.user.id })]);
  });

  it('saves what the device made, without ever showing the key', async () => {
    const t = setup();
    const { view, authenticator } = await t.register(new SoftwareAuthenticator(), t.user, { synced: true }, '  Work laptop ');
    expect(view).toEqual({ id: expect.any(String), name: 'Work laptop', createdAt: NOW.toISOString(), lastUsedAt: null, deviceType: 'multiDevice', backedUp: true, transports: ['internal'] });
    expect(t.passkeys.rows[0]).toMatchObject({ userId: 'u1', credentialId: authenticator.id, counter: 0, publicKey: expect.any(String) });
    expect(JSON.stringify(view)).not.toContain(t.passkeys.rows[0]!.publicKey);
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:passkey-add', outcome: 'success', details: expect.objectContaining({ name: 'Work laptop' }) }));
    expect(t.challenges.rows).toEqual([]);
  });

  it('uses one handle for all the passkeys of a person, and numbers the unnamed ones', async () => {
    const t = setup();
    const first = await t.register();
    const second = await t.register();
    expect(second.options.user.id).toBe(first.options.user.id);
    expect(second.options.excludeCredentials).toEqual([expect.objectContaining({ id: first.authenticator.id })]);
    expect(t.passkeys.rows.map((r) => r.userHandle)).toEqual([first.options.user.id, first.options.user.id]);
    expect([first.view.name, second.view.name]).toEqual(['Passkey 1', 'Passkey 2']);
    expect(first.options.user.id).not.toBe((await setup().register()).options.user.id);
  });

  it('refuses another origin, another domain, a wrong challenge and a missing one, each with its reason', async () => {
    const cases: [object, string][] = [
      [{ origin: 'https://evil.example' }, 'origin'],
      [{ rpId: 'evil.example' }, 'rp-id'],
      [{ challenge: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, 'challenge'],
    ];
    for (const [ceremony, reason] of cases) {
      const t = setup();
      const options = await t.service.registrationOptions(t.user, 'Ana', NOW);
      const refused = await failure(t.service.finishRegistration(t.user, undefined, new SoftwareAuthenticator().create(options, ceremony) as never, NOW));
      expect(refused).toEqual({ status: 401, errorCode: 'passkey_invalid' });
      expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:passkey-add', outcome: 'denied', details: { reason } }));
      expect(t.passkeys.rows).toEqual([]);
    }
    const t = setup();
    expect(await failure(t.service.finishRegistration(t.user, undefined, new SoftwareAuthenticator().create({ challenge: 'x', rp: {}, user: { id: 'y' } }) as never, NOW))).toEqual({ status: 400, errorCode: 'passkey_expired' });
  });

  it('spends the challenge on the first answer, right or wrong, and drops it after two minutes', async () => {
    const t = setup();
    const authenticator = new SoftwareAuthenticator();
    const options = await t.service.registrationOptions(t.user, 'Ana', NOW);
    await failure(t.service.finishRegistration(t.user, undefined, authenticator.create(options, { origin: 'https://evil.example' }) as never, NOW));
    expect(await failure(t.service.finishRegistration(t.user, undefined, authenticator.create(options) as never, NOW))).toEqual({ status: 400, errorCode: 'passkey_expired' });

    const late = await t.service.registrationOptions(t.user, 'Ana', NOW);
    expect(await failure(t.service.finishRegistration(t.user, undefined, authenticator.create(late) as never, later(PASSKEY_CHALLENGE_TTL_SECONDS + 1)))).toEqual({ status: 400, errorCode: 'passkey_expired' });
    expect(t.challenges.rows).toEqual([]);
  });

  it('ties the challenge to the session and the person that asked', async () => {
    const t = setup();
    const options = await t.service.registrationOptions(t.user, 'Ana', NOW);
    const other = { ...t.user, sessionId: 's2' };
    expect(await failure(t.service.finishRegistration(other, undefined, new SoftwareAuthenticator().create(options) as never, NOW))).toEqual({ status: 400, errorCode: 'passkey_expired' });
  });

  it('needs a session, refuses a passkey that is already saved, and stops at the limit', async () => {
    const t = setup();
    expect(await failure(t.service.registrationOptions({ ...t.user, sessionId: undefined }, 'Ana', NOW))).toEqual({ status: 409, errorCode: 'session_unknown' });
    const { authenticator } = await t.register();
    const options = await t.service.registrationOptions(t.user, 'Ana', NOW);
    expect(await failure(t.service.finishRegistration(t.user, undefined, authenticator.create(options) as never, NOW))).toEqual({ status: 409, errorCode: 'passkey_exists' });
    for (let n = 0; n < MAX_PASSKEYS_PER_USER; n++) t.passkeys.rows.push({ ...t.passkeys.rows[0]!, id: `p${n}`, credentialId: `c${n}` });
    expect(await failure(t.service.registrationOptions(t.user, 'Ana', NOW))).toEqual({ status: 409, errorCode: 'passkey_limit' });
  });
});

describe('PasskeysService: signing in', () => {
  async function saved() {
    const t = setup();
    const { authenticator } = await t.register(new SoftwareAuthenticator(), t.user, { synced: true });
    return { ...t, authenticator };
  }

  it('finds the person from the passkey, verifies it and moves the counter', async () => {
    const t = await saved();
    const { ticket, options } = await t.service.loginOptions(NOW);
    expect(options).toMatchObject({ rpId: 'localhost', userVerification: 'preferred' });
    expect(options.allowCredentials ?? []).toEqual([]);
    const check = await t.service.checkLogin(ticket, t.authenticator.get(options) as never, later(5));
    expect(check).toMatchObject({ ok: true, userVerified: true, backedUp: true, passkey: { userId: 'u1', counter: 1 } });
    expect(t.passkeys.rows[0]).toMatchObject({ counter: 1, lastUsedAt: later(5) });
  });

  it('works once per ticket, and a ticket works only for the challenge it was made for', async () => {
    const t = await saved();
    const first = await t.service.loginOptions(NOW);
    const second = await t.service.loginOptions(NOW);
    const answer = t.authenticator.get(first.options) as never;
    expect(await t.service.checkLogin(second.ticket, answer, NOW)).toMatchObject({ ok: false, reason: 'challenge' });
    expect(await t.service.checkLogin(first.ticket, answer, NOW)).toMatchObject({ ok: true });
    expect(await t.service.checkLogin(first.ticket, answer, NOW)).toMatchObject({ ok: false, reason: 'expired' });
    expect(await t.service.checkLogin('not-a-ticket', answer, NOW)).toMatchObject({ ok: false, reason: 'expired' });
    // Only the hash of the ticket is stored.
    expect(t.challenges.rows.map((r) => r.binding)).toEqual([]);
    const third = await t.service.loginOptions(NOW);
    expect(t.challenges.rows.some((r) => r.binding === third.ticket)).toBe(false);
    expect(t.challenges.rows.some((r) => r.binding === createHash('sha256').update(third.ticket).digest('hex'))).toBe(true);
  });

  it('refuses an old ticket after two minutes', async () => {
    const t = await saved();
    const { ticket, options } = await t.service.loginOptions(NOW);
    expect(await t.service.checkLogin(ticket, t.authenticator.get(options) as never, later(PASSKEY_CHALLENGE_TTL_SECONDS + 1))).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('refuses a counter that did not rise, but takes an authenticator that never counts', async () => {
    const t = await saved();
    const attempt = async (ceremony: object) => {
      const { ticket, options } = await t.service.loginOptions(NOW);
      return t.service.checkLogin(ticket, t.authenticator.get(options, ceremony) as never, NOW);
    };
    expect(await attempt({ counter: 7 })).toMatchObject({ ok: true });
    for (const counter of [7, 3, 0]) {
      const refused = await attempt({ counter });
      expect(refused).toMatchObject({ ok: false, reason: 'counter-regression', userId: 'u1' });
      expect((refused as { error: ApiException }).error.getResponse()).toMatchObject({ errorCode: 'passkey_cloned' });
    }
    expect(t.passkeys.rows[0]!.counter).toBe(7);
    expect(await attempt({ counter: 8 })).toMatchObject({ ok: true });

    const flat = setup();
    const { authenticator } = await flat.register(new SoftwareAuthenticator(), flat.user, { counter: 0 });
    for (let n = 0; n < 3; n++) {
      const { ticket, options } = await flat.service.loginOptions(NOW);
      expect(await flat.service.checkLogin(ticket, authenticator.get(options, { counter: 0 }) as never, NOW)).toMatchObject({ ok: true });
    }
  });

  it('does not let two answers with the same counter both win', async () => {
    const t = await saved();
    const a = await t.service.loginOptions(NOW);
    const b = await t.service.loginOptions(NOW);
    const answerA = t.authenticator.get(a.options, { counter: 5 }) as never;
    const answerB = t.authenticator.get(b.options, { counter: 5 }) as never;
    const results = await Promise.all([t.service.checkLogin(a.ticket, answerA, NOW), t.service.checkLogin(b.ticket, answerB, NOW)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });

  it('says a passkey is unknown, refuses a wrong user handle, and reports whether the device verified the person', async () => {
    const t = await saved();
    const stranger = new SoftwareAuthenticator();
    const started = await t.service.loginOptions(NOW);
    expect(await t.service.checkLogin(started.ticket, stranger.get(started.options) as never, NOW)).toMatchObject({ ok: false, reason: 'unknown', userId: null });

    t.authenticator.userHandle = Buffer.from('someone else').toString('base64url');
    const wrongHandle = await t.service.loginOptions(NOW);
    expect(await t.service.checkLogin(wrongHandle.ticket, t.authenticator.get(wrongHandle.options) as never, NOW)).toMatchObject({ ok: false, reason: 'user-handle', userId: 'u1' });

    const unverified = await t.service.loginOptions(NOW);
    t.authenticator.userHandle = t.passkeys.rows[0]!.userHandle;
    expect(await t.service.checkLogin(unverified.ticket, t.authenticator.get(unverified.options, { userVerified: false }) as never, NOW)).toMatchObject({ ok: true, userVerified: false });
  });
});

describe('PasskeysService: as a second factor', () => {
  const session = { id: 'm1', userId: 'u1' };

  async function saved() {
    const t = setup();
    const { authenticator } = await t.register();
    return { ...t, authenticator };
  }

  it('offers only the person\'s own passkeys and asks the device to verify them', async () => {
    const t = await saved();
    await t.register(new SoftwareAuthenticator(), { ...t.user, id: 'u2', sessionId: 's9' } as never);
    const options = await t.service.sessionOptions(session, 'mfa', NOW);
    expect(options.userVerification).toBe('required');
    expect(options.allowCredentials).toEqual([expect.objectContaining({ id: t.authenticator.id })]);
    expect(t.challenges.rows).toEqual([expect.objectContaining({ purpose: 'mfa', binding: 'm1', userId: 'u1' })]);
    expect(await failure(t.service.sessionOptions({ id: 'm2', userId: 'nobody' }, 'mfa', NOW))).toEqual({ status: 400, errorCode: 'mfa_method_unavailable' });
  });

  it('accepts a verified answer of the person\'s own passkey, once', async () => {
    const t = await saved();
    const options = await t.service.sessionOptions(session, 'mfa', NOW);
    const answer = t.authenticator.get(options) as never;
    expect(await t.service.checkSession(session, 'mfa', answer, NOW)).toMatchObject({ ok: true, userVerified: true });
    expect(await t.service.checkSession(session, 'mfa', answer, NOW)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('refuses an answer the device did not verify, and a passkey of somebody else', async () => {
    const t = await saved();
    const options = await t.service.sessionOptions(session, 'mfa', NOW);
    const unverified = await t.service.checkSession(session, 'mfa', t.authenticator.get(options, { userVerified: false }) as never, NOW);
    expect(unverified).toMatchObject({ ok: false, reason: 'user-verification' });
    expect((unverified as { error: ApiException }).error.getResponse()).toMatchObject({ errorCode: 'passkey_not_verified' });

    const other = setup();
    const { authenticator: theirs } = await other.register();
    const again = await t.service.sessionOptions(session, 'mfa', NOW);
    expect(await t.service.checkSession(session, 'mfa', theirs.get(again) as never, NOW)).toMatchObject({ ok: false, reason: 'unknown' });
  });

  it('keeps a sign-in check and a step-up apart, and each to its own session', async () => {
    const t = await saved();
    const options = await t.service.sessionOptions(session, 'mfa', NOW);
    expect(await t.service.checkSession(session, 'step_up', t.authenticator.get(options) as never, NOW)).toMatchObject({ ok: false, reason: 'expired' });
    const again = await t.service.sessionOptions(session, 'mfa', NOW);
    expect(await t.service.checkSession({ id: 'm9', userId: 'u1' }, 'mfa', t.authenticator.get(again) as never, NOW)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('replaces a challenge that was not answered', async () => {
    const t = await saved();
    await t.service.sessionOptions(session, 'mfa', NOW);
    const second = await t.service.sessionOptions(session, 'mfa', NOW);
    expect(t.challenges.rows).toHaveLength(1);
    expect(t.challenges.rows[0]!.challenge).toBe(second.challenge);
  });
});

describe('PasskeysService: managing passkeys', () => {
  it('lists, renames and removes only the person\'s own, and audits it', async () => {
    const t = setup();
    const { view } = await t.register(new SoftwareAuthenticator(), t.user, {}, 'Old');
    expect((await t.service.list('u1')).map((p) => p.name)).toEqual(['Old']);
    expect(await t.service.list('u2')).toEqual([]);
    expect(await failure(t.service.rename('u2', view.id, 'Mine'))).toEqual({ status: 404, errorCode: 'not_found' });
    expect(await failure(t.service.remove('u2', view.id))).toEqual({ status: 404, errorCode: 'not_found' });
    expect((await t.service.rename('u1', view.id, 'Phone')).name).toBe('Phone');
    await t.service.remove('u1', view.id);
    expect(await t.service.count('u1')).toBe(0);
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:passkey-rename', details: expect.objectContaining({ from: 'Old', name: 'Phone' }) }));
    expect(t.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth:passkey-remove', details: expect.objectContaining({ name: 'Phone' }) }));
  });

  it('keeps the last passkey of a person who has no other way to sign in', async () => {
    const social = setup({}, { password: false, identities: 0 });
    const { view } = await social.register();
    expect(await failure(social.service.remove('u1', view.id))).toEqual({ status: 409, errorCode: 'last_sign_in_method' });
    expect(await social.service.count('u1')).toBe(1);
    // A second passkey, a linked social account or a password makes it removable.
    await social.register();
    await social.service.remove('u1', view.id);
    const linked = setup({}, { password: false, identities: 1 });
    await linked.service.remove('u1', (await linked.register()).view.id);
    const password = setup();
    await password.service.remove('u1', (await password.register()).view.id);
    expect(await password.service.count('u1')).toBe(0);
  });

  it('removes every passkey of a person (account recovery) and purges old challenges', async () => {
    const t = setup();
    await t.register();
    await t.register();
    expect(await t.service.removeAll('u1')).toBe(2);
    await t.service.sessionOptions({ id: 'm1', userId: 'u1' }, 'mfa', NOW).catch(() => undefined);
    t.challenges.rows.push({ id: 'old', purpose: 'login', binding: 'x', userId: null, challenge: 'c', createdAt: NOW, expiresAt: new Date(NOW.getTime() - 7_200_000) });
    expect(await t.service.purge(NOW)).toBe(1);
  });
});

describe('PasskeysService: the configured domain', () => {
  it('uses the environment, not the request', () => {
    const t = setup({ WEB_BASE_URL: 'https://app.example.com', WEBAUTHN_RP_ID: 'example.com', WEBAUTHN_RP_NAME: 'Acme', WEBAUTHN_ORIGINS: ['https://app.example.com', 'https://www.example.com'] });
    expect(t.service.settings).toEqual({ rpId: 'example.com', rpName: 'Acme', origins: ['https://app.example.com', 'https://www.example.com'] });
  });

  it('accepts every configured origin and no other', async () => {
    const t = setup({ WEB_BASE_URL: 'https://app.example.com', WEBAUTHN_RP_ID: 'example.com', WEBAUTHN_ORIGINS: ['https://app.example.com', 'https://www.example.com'] });
    for (const [origin, ok] of [['https://www.example.com', true], ['https://app.example.com', true], ['https://example.com', false], ['http://app.example.com', false]] as const) {
      const options = await t.service.registrationOptions(t.user, 'Ana', NOW);
      const attempt = t.service.finishRegistration(t.user, undefined, new SoftwareAuthenticator().create(options, { origin, rpId: 'example.com' }) as never, NOW);
      if (ok) await expect(attempt).resolves.toBeDefined();
      else expect(await failure(attempt)).toEqual({ status: 401, errorCode: 'passkey_invalid' });
    }
  });
});
