import type { AuditEvent } from '../audit/audit-event.js';
import { FAILED_LOGIN_TYPE, mapAuditEvent } from './in-app.mapping.js';
import { failedAttemptsText } from './in-app-notifications.service.js';

const event = (overrides: Partial<AuditEvent>): AuditEvent => ({
  id: 'a1',
  action: 'x',
  outcome: 'success',
  actorId: 'u1',
  resourceType: 'users',
  resourceId: 'u1',
  details: null,
  ip: '10.0.0.1',
  userAgent: 'ua',
  requestId: 'r1',
  createdAt: new Date(),
  transactional: false,
  ...overrides,
});

describe('mapAuditEvent for sessions', () => {
  it('tells the user which of their sessions an administrator ended, without the admin network details', () => {
    const draft = mapAuditEvent(event({ action: 'users:revoke-session', actorId: 'admin', resourceId: 'u2', details: { sessionId: 's1', device: 'Safari on iOS' } }));
    expect(draft).toMatchObject({ userId: 'u2', type: 'account.session-revoked', category: 'account', severity: 'warning', byAdmin: true, showNetwork: false });
    expect(draft?.title).toContain('Safari on iOS');
  });

  it('confirms to the user that they ended a session', () => {
    const draft = mapAuditEvent(event({ action: 'auth:session-revoke', details: { sessionId: 's1', device: 'Chrome on Windows', current: false } }));
    expect(draft).toMatchObject({ userId: 'u1', type: 'security.session-revoked', category: 'security', severity: 'info', byAdmin: false, showNetwork: true });
    expect(draft?.title).toBe('Signed out of Chrome on Windows');
  });

  it('counts the sessions ended with the others', () => {
    expect(mapAuditEvent(event({ action: 'auth:sessions-revoke-others', details: { count: 1 } }))?.body).toBe('1 other session was ended from your account.');
    expect(mapAuditEvent(event({ action: 'auth:sessions-revoke-others', details: { count: 3 } }))).toMatchObject({ type: 'security.sessions-revoked', severity: 'warning', body: '3 other sessions were ended from your account.' });
  });

  it('copes with details that are missing', () => {
    expect(mapAuditEvent(event({ action: 'auth:session-revoke' }))?.title).toBe('Signed out of a device');
  });
});

describe('mapAuditEvent', () => {
  it('groups wrong passwords and codes as failed sign-ins on the account owner', () => {
    for (const reason of ['wrong-password', 'mfa-invalid']) {
      const draft = mapAuditEvent(event({ action: 'auth:login', outcome: 'denied', actorId: 'u1', details: { reason } }));
      expect(draft).toMatchObject({ userId: 'u1', type: FAILED_LOGIN_TYPE, severity: 'warning', group: 'login-failed', showNetwork: true });
    }
  });

  it.each(['unknown-email', 'locked', 'status-pending'])('ignores a denied login for %s', (reason) => {
    expect(mapAuditEvent(event({ action: 'auth:login', outcome: 'denied', actorId: 'u1', details: { reason } }))).toBeNull();
  });

  it('ignores a failed attempt with no known account', () => {
    expect(mapAuditEvent(event({ action: 'auth:login', outcome: 'denied', actorId: null, details: { reason: 'wrong-password' } }))).toBeNull();
  });

  it('ignores successful logins', () => {
    expect(mapAuditEvent(event({ action: 'auth:login' }))).toBeNull();
  });

  it('flags a lockout as critical', () => {
    expect(mapAuditEvent(event({ action: 'auth:lockout' }))).toMatchObject({ severity: 'critical', type: 'security.lockout' });
  });

  it('marks a password change by an admin and hides network details of the admin', () => {
    const draft = mapAuditEvent(event({ action: 'users:reset-password', actorId: 'admin', resourceId: 'u2' }));
    expect(draft).toMatchObject({ userId: 'u2', byAdmin: true, showNetwork: false, severity: 'critical' });
  });

  it('keeps the own-password-change email as the duplicate-free case', () => {
    expect(mapAuditEvent(event({ action: 'auth:change-password' }))).toMatchObject({ dedicatedEmail: false, byAdmin: false, showNetwork: true });
  });

  it('describes MFA changes and removals', () => {
    expect(mapAuditEvent(event({ action: 'auth:mfa-enable' }))).toMatchObject({ type: 'security.mfa-changed', changes: { method: 'totp', action: 'added' } });
    expect(mapAuditEvent(event({ action: 'auth:mfa-method-add', details: { method: 'email' } }))).toMatchObject({ changes: { method: 'email', action: 'added' } });
    expect(mapAuditEvent(event({ action: 'auth:mfa-disable' }))).toMatchObject({ type: 'security.mfa-disabled', severity: 'critical' });
    expect(mapAuditEvent(event({ action: 'users:reset-mfa', actorId: 'admin', resourceId: 'u2' }))).toMatchObject({ userId: 'u2', byAdmin: true });
  });

  it('reports only real role changes', () => {
    const changed = mapAuditEvent(event({ action: 'users:assign-roles', actorId: 'admin', resourceId: 'u2', details: { from: ['viewer'], to: ['viewer', 'editor'] } }));
    expect(changed).toMatchObject({ userId: 'u2', category: 'account', title: 'Your roles changed: added editor', changes: { added: ['editor'], removed: [] } });
    expect(mapAuditEvent(event({ action: 'users:assign-roles', actorId: 'admin', resourceId: 'u2', details: { from: ['viewer'], to: ['editor'] } }))?.title).toBe('Your roles changed: added editor; removed viewer');
    expect(mapAuditEvent(event({ action: 'users:assign-roles', details: { from: ['a'], to: ['a'] } }))).toBeNull();
  });

  it('reports a status change only when it changed', () => {
    expect(mapAuditEvent(event({ action: 'users:manage-status', actorId: 'admin', resourceId: 'u2', details: { from: 'active', to: 'suspended' } }))).toMatchObject({ severity: 'critical', changes: { from: 'active', to: 'suspended' } });
    expect(mapAuditEvent(event({ action: 'users:manage-status', details: { from: 'active', to: 'active' } }))).toBeNull();
  });

  it('names the social provider', () => {
    expect(mapAuditEvent(event({ action: 'auth:identity-link', details: { provider: 'google' } }))?.title).toBe('Google account linked');
    expect(mapAuditEvent(event({ action: 'auth:identity-unlink', details: { provider: 'facebook' } }))?.title).toBe('Facebook account unlinked');
  });

  it('only maps successful contact changes', () => {
    expect(mapAuditEvent(event({ action: 'auth:phone-verify' }))).toMatchObject({ type: 'account.contact-changed' });
    expect(mapAuditEvent(event({ action: 'auth:phone-verify', outcome: 'denied' }))).toBeNull();
  });

  it('maps recovery decisions and nothing for unknown actions', () => {
    expect(mapAuditEvent(event({ action: 'auth:recovery-decision', details: { decision: 'approved' } }))).toMatchObject({ severity: 'critical' });
    expect(mapAuditEvent(event({ action: 'auth:recovery-decision', details: { decision: 'maybe' } }))).toBeNull();
    expect(mapAuditEvent(event({ action: 'something:else' }))).toBeNull();
  });
});

describe('failedAttemptsText', () => {
  it('counts the attempts in plain words, with no raw time', () => {
    const now = new Date('2026-12-16T02:12:00.000Z');
    expect(failedAttemptsText(2, new Date('2026-12-16T02:09:40.882Z'), now)).toBe('2 failed sign-in attempts within 3 minutes.');
    expect(failedAttemptsText(2, now, now)).toBe('2 failed sign-in attempts within 1 minute.');
  });
});

describe('mapAuditEvent for passkeys', () => {
  it('tells the person a passkey was added or removed, by name', () => {
    expect(mapAuditEvent(event({ action: 'auth:passkey-add', details: { name: 'Work laptop' } }))).toMatchObject({
      userId: 'u1',
      type: 'security.passkey-added',
      severity: 'info',
      category: 'security',
      title: 'A passkey was added',
      body: '"Work laptop" can now be used to sign in to your account.',
      changes: { passkey: 'Work laptop', action: 'added' },
    });
    const removed = mapAuditEvent(event({ action: 'auth:passkey-remove', details: { name: 'Old phone' } }));
    expect(removed).toMatchObject({ type: 'security.passkey-removed', severity: 'warning', title: 'A passkey was removed', body: '"Old phone" can no longer be used to sign in to your account.' });
    expect(removed?.actions).toContain('not-me');
  });

  it('copes with no name, and ignores a refusal', () => {
    expect(mapAuditEvent(event({ action: 'auth:passkey-add', details: {} }))?.body).toBe('A passkey can now be used to sign in to your account.');
    expect(mapAuditEvent(event({ action: 'auth:passkey-add', outcome: 'denied', details: { reason: 'origin' } }))).toBeNull();
    expect(mapAuditEvent(event({ action: 'auth:passkey-rename', details: { name: 'x' } }))).toBeNull();
  });
});

describe('mapAuditEvent for the in-app authenticator', () => {
  it('tells the person it was turned on or off, never with a code', () => {
    const on = mapAuditEvent(event({ action: 'auth:inapp-authenticator-on' }));
    expect(on).toMatchObject({ userId: 'u1', type: 'security.inapp-authenticator-on', category: 'security', severity: 'warning', changes: { method: 'inapp', action: 'added' } });
    expect(on?.actions).toContain('not-me');
    expect(mapAuditEvent(event({ action: 'auth:inapp-authenticator-off' }))).toMatchObject({ type: 'security.inapp-authenticator-off', severity: 'info' });
    expect(mapAuditEvent(event({ action: 'auth:inapp-authenticator-on', outcome: 'denied' }))).toBeNull();
  });
});

describe('mapAuditEvent for sign-in approvals', () => {
  const details = { device: 'Chrome on Android', ip: '8.8.8.8', location: 'Manila, Philippines', kind: 'login' };

  it('notes an approval as information and describes the new sign-in, not the answering device', () => {
    const draft = mapAuditEvent(event({ action: 'auth:approval-approve', details }));
    expect(draft).toMatchObject({ userId: 'u1', type: 'security.sign-in-approved', severity: 'info', showNetwork: false, changes: { device: 'Chrome on Android', ip: '8.8.8.8', location: 'Manila, Philippines' } });
  });

  it('makes a denial and a block critical and tells the person to change their password', () => {
    for (const [action, type] of [['auth:approval-deny', 'security.sign-in-denied'], ['auth:approval-block', 'security.sign-in-blocked']] as const) {
      const draft = mapAuditEvent(event({ action, details }));
      expect(draft).toMatchObject({ type, severity: 'critical', category: 'security' });
      expect(draft?.body).toContain('change it now');
      expect(draft?.actions).toContain('not-me');
    }
  });

  describe('for a step-up', () => {
    const stepUp = { ...details, kind: 'step_up', action: 'sessions.revoke', actionLabel: 'Sign out of another session' };

    it('says what was asked for', () => {
      const draft = mapAuditEvent(event({ action: 'auth:approval-approve', details: stepUp }));
      expect(draft).toMatchObject({ type: 'security.request-approved', severity: 'info', changes: { action: 'Sign out of another session' } });
      expect(draft?.title).toBe('You approved a request from Chrome on Android');
      expect(draft?.body).toContain('asked to sign out of another session');
      expect(`${draft?.title}${draft?.body}`).not.toMatch(/sign-in/i);
    });

    it('treats a denial and a block as critical and says the blocked device was signed out', () => {
      const denied = mapAuditEvent(event({ action: 'auth:approval-deny', details: stepUp }));
      expect(denied).toMatchObject({ type: 'security.request-denied', severity: 'critical' });
      expect(denied?.body).toContain('to sign out of another session was denied');
      const blocked = mapAuditEvent(event({ action: 'auth:approval-block', details: stepUp }));
      expect(blocked).toMatchObject({ type: 'security.request-blocked', severity: 'critical' });
      expect(blocked?.body).toContain('every session on it was signed out');
      expect(blocked?.actions).toContain('not-me');
    });

    it('uses a generic wording for an action that is not known, and never the text in the log', () => {
      const draft = mapAuditEvent(event({ action: 'auth:approval-deny', details: { ...stepUp, action: 'unknown', actionLabel: '<b>hack</b>' } }));
      expect(draft?.body).toContain('to make a sensitive change was denied');
      expect(JSON.stringify(draft)).not.toContain('hack');
    });
  });

  it('does not add a second notification for the device block that came with it', () => {
    expect(mapAuditEvent(event({ action: 'auth:device-block', details: { label: 'Chrome on Android', via: 'approval' } }))).toBeNull();
    expect(mapAuditEvent(event({ action: 'auth:device-block', details: { label: 'Chrome on Android' } }))).not.toBeNull();
  });
});
