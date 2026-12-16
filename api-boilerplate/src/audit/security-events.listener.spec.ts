import { Logger } from '@nestjs/common';
import type { AuthenticationEvents } from '@nestjs/authentication';
import type { AuthorizationEvents } from '@nestjs/authorization';
import { Subject } from 'rxjs';
import type { AuditEntry, AuditService } from './audit.service.js';
import { SecurityEventsListener } from './security-events.listener.js';

function setup() {
  const entries: AuditEntry[] = [];
  const audit = { record: vi.fn(async (entry: AuditEntry) => void entries.push(entry)) };
  const authentication = new Subject<unknown>();
  const authorization = new Subject<unknown>();
  const listener = new SecurityEventsListener(
    audit as unknown as AuditService,
    { events$: authentication } as unknown as AuthenticationEvents,
    { events$: authorization } as unknown as AuthorizationEvents,
  );
  listener.onModuleInit();
  return { listener, entries, authentication, authorization };
}

const USER = 'u0000000-0000-4000-8000-000000000001';

describe('SecurityEventsListener', () => {
  beforeEach(() => vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it('records refresh token reuse with the token family id', async () => {
    const { entries, authentication } = setup();
    authentication.next({ type: 'refresh-token-reused', userId: USER, tokenFamilyId: 'fam-1' });
    await vi.waitFor(() => expect(entries).toHaveLength(1));
    expect(entries[0]).toEqual({
      action: 'auth:refresh-token-reused',
      outcome: 'denied',
      actorId: USER,
      resourceType: 'users',
      resourceId: USER,
      details: { familyId: 'fam-1' },
    });
  });

  it('records MFA failures and sign-outs', async () => {
    const { entries, authentication } = setup();
    authentication.next({ type: 'mfa-failed', userId: USER, method: 'totp', failures: 3, locked: false });
    authentication.next({ type: 'sign-out', userId: USER, everywhere: true });
    authentication.next({ type: 'sign-out', userId: USER, everywhere: false });
    await vi.waitFor(() => expect(entries).toHaveLength(3));
    expect(entries.map((e) => e.action)).toEqual(['auth:mfa-failed', 'auth:sign-out-everywhere', 'auth:sign-out']);
    expect(entries[0]!.details).toEqual({ method: 'totp', failures: 3, locked: false });
  });

  it('ignores other authentication events', async () => {
    const { entries, authentication } = setup();
    authentication.next({ type: 'signed-in', userId: USER });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(entries).toEqual([]);
  });

  it('records route-level denials', async () => {
    const { entries, authorization } = setup();
    authorization.next({ type: 'denied', policy: 'AccessPolicy', ability: 'perform', reason: 'forbidden', user: { id: USER }, args: ['users:delete'], handler: 'UsersController.remove' });
    authorization.next({ type: 'denied', policy: null, ability: null, reason: 'unauthenticated', user: null, args: [] });
    await vi.waitFor(() => expect(entries).toHaveLength(2));
    expect(entries[0]).toEqual({
      action: 'users:delete',
      outcome: 'denied',
      actorId: USER,
      details: { handler: 'UsersController.remove', reason: 'forbidden', policy: 'AccessPolicy' },
    });
    expect(entries[1]).toMatchObject({ action: 'route', actorId: null, details: { reason: 'unauthenticated' } });
  });

  it('stops listening on shutdown', async () => {
    const { listener, entries, authentication } = setup();
    listener.onModuleDestroy();
    authentication.next({ type: 'sign-out', userId: USER, everywhere: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(entries).toEqual([]);
  });
});
