import type { AuditEvent } from '../audit/audit-event.js';
import type { NotificationCategory, NotificationSeverity } from './entities/user-notification.entity.js';
import { stepUpActionLabel, stepUpActionPhrase } from '../auth/step-up-actions.js';

export const FAILED_LOGIN_TYPE = 'security.login-failed';
export const FAILED_LOGIN_WINDOW_MS = 15 * 60_000;

export interface NotificationDraft {
  userId: string;
  category: NotificationCategory;
  type: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  changes?: Record<string, unknown>;
  actions: string[];
  /** The affected user did not cause this: show the actor's display name and role, never their network details. */
  byAdmin: boolean;
  /** Show the IP and device of the request (only the user's own actions and attempts on their account). */
  showNetwork: boolean;
  /** Whether a dedicated email already goes out for this event, so the email copy would be a duplicate. */
  dedicatedEmail: boolean;
  group?: 'login-failed';
}

const SECURITY_ACTIONS = ['not-me', 'review-devices', 'review-security'];
const FAILED_LOGIN_REASONS = new Set(['wrong-password', 'mfa-invalid']);

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const PROVIDERS: Record<string, string> = { google: 'Google', facebook: 'Facebook' };

/** Maps an audit event to the notification the affected user should see, or null. Pure: no I/O. */
export function mapAuditEvent(event: AuditEvent): NotificationDraft | null {
  const details = event.details ?? {};
  const target = event.resourceType === 'users' && event.resourceId ? event.resourceId : event.actorId;
  if (!target) return null;
  const byAdmin = !!event.actorId && !!event.resourceId && event.actorId !== event.resourceId && event.resourceType === 'users';
  const base = { userId: target, byAdmin, showNetwork: !byAdmin, dedicatedEmail: false, actions: SECURITY_ACTIONS };

  switch (event.action) {
    case 'auth:login': {
      if (event.outcome === 'denied' && details.reason === 'device-blocked' && event.actorId) {
        return { ...base, userId: event.actorId, byAdmin: false, showNetwork: true, category: 'security', type: 'security.blocked-device', severity: 'critical', title: 'A blocked device tried to sign in', body: 'A device you blocked entered your correct password and was refused. Change your password if this was not you.' };
      }
      if (event.outcome !== 'denied' || !FAILED_LOGIN_REASONS.has(String(details.reason))) return null;
      if (!event.actorId) return null;
      return {
        ...base,
        userId: event.actorId,
        byAdmin: false,
        showNetwork: true,
        category: 'security',
        type: FAILED_LOGIN_TYPE,
        severity: 'warning',
        title: 'Failed sign-in attempt',
        body: 'Someone tried to sign in to your account with a wrong password or code.',
        group: 'login-failed',
      };
    }
    case 'auth:lockout':
      return {
        ...base,
        category: 'security',
        type: 'security.lockout',
        severity: 'critical',
        title: 'Your account was locked after too many attempts',
        body: 'Too many failed sign-in attempts locked your account temporarily.',
      };
    case 'auth:new-device': {
      const device = asString(details.device) ?? 'a new device';
      return { ...base, category: 'security', type: 'security.new-device', severity: 'warning', title: `New sign-in from ${device}`, body: `Your account was used to sign in from ${device}.`, dedicatedEmail: true };
    }
    case 'auth:change-password':
    case 'auth:password-reset':
    case 'users:reset-password':
      if (event.outcome !== 'success') return null;
      return {
        ...base,
        category: 'security',
        type: 'security.password-changed',
        severity: 'critical',
        title: 'Your password was changed',
        body: byAdmin ? 'An administrator set a new password for your account. All sessions were signed out.' : 'Your password was changed and all sessions were signed out.',
        dedicatedEmail: event.action !== 'auth:change-password',
      };
    case 'auth:mfa-enable':
      return { ...base, category: 'security', type: 'security.mfa-changed', severity: 'warning', title: 'Your sign-in security changed: authenticator app added', body: 'An authenticator app was added to your account.', changes: { method: 'totp', action: 'added' }, dedicatedEmail: true };
    case 'auth:mfa-recovery-codes':
      return { ...base, category: 'security', type: 'security.mfa-changed', severity: 'warning', title: 'Your sign-in security changed: backup codes regenerated', body: 'New backup codes were generated. The old ones no longer work.', changes: { method: 'backup', action: 'regenerated' }, dedicatedEmail: true };
    case 'auth:mfa-method-add':
      return { ...base, category: 'security', type: 'security.mfa-changed', severity: 'warning', title: `Your sign-in security changed: ${asString(details.method) ?? 'method'} added`, body: 'A sign-in verification method was added to your account.', changes: { method: details.method ?? null, action: 'added' }, dedicatedEmail: true };
    case 'auth:mfa-disable':
    case 'users:reset-mfa':
      if (event.outcome !== 'success') return null;
      return {
        ...base,
        category: 'security',
        type: 'security.mfa-disabled',
        severity: 'critical',
        title: 'Two-step verification was turned off',
        body: byAdmin ? 'An administrator removed two-step verification from your account.' : 'Two-step verification was turned off for your account.',
        changes: { action: 'disabled' },
        dedicatedEmail: true,
      };
    case 'users:assign-roles': {
      const from = asStrings(details.from);
      const to = asStrings(details.to);
      const added = to.filter((r) => !from.includes(r));
      const removed = from.filter((r) => !to.includes(r));
      if (added.length === 0 && removed.length === 0) return null;
      return {
        ...base,
        category: 'account',
        type: 'account.roles-changed',
        severity: 'warning',
        title: `Your roles changed: ${[added.length ? `added ${added.join(', ')}` : '', removed.length ? `removed ${removed.join(', ')}` : ''].filter(Boolean).join('; ')}`,
        body: 'The roles of your account were changed.',
        changes: { added, removed },
        actions: ['review-security'],
        showNetwork: false,
      };
    }
    case 'users:manage-status': {
      const from = asString(details.from);
      const to = asString(details.to);
      if (!to || from === to) return null;
      return { ...base, category: 'account', type: 'account.status-changed', severity: 'critical', title: 'Your account status changed', body: `Your account is now ${to}.`, changes: { from: from ?? null, to }, actions: ['review-security'], showNetwork: false };
    }
    case 'users:revoke-sessions':
      return { ...base, category: 'account', type: 'account.sessions-revoked', severity: 'critical', title: 'Your account status changed', body: 'An administrator signed you out of every session.', changes: { sessions: 'revoked' }, actions: ['review-security'], showNetwork: false };
    case 'users:revoke-session': {
      const device = asString(details.device) ?? 'a device';
      return { ...base, category: 'account', type: 'account.session-revoked', severity: 'warning', title: `An administrator signed you out of ${device}`, body: `One of your sessions, ${device}, was ended by an administrator.`, changes: { session: 'revoked', device }, actions: ['review-devices', 'review-security'], showNetwork: false };
    }
    case 'auth:approval-approve':
    case 'auth:approval-deny':
    case 'auth:approval-block': {
      if (event.outcome !== 'success') return null;
      // The request the decision answered, not the device that answered it: the event's own IP and browser are the answering device's.
      const device = asString(details.device) ?? 'a new device';
      const place = asString(details.location);
      const stepUp = details.kind === 'step_up';
      const what = stepUpActionPhrase(details.action);
      const changes = { device, ip: details.ip ?? null, ...(place ? { location: place } : {}), kind: asString(details.kind) ?? 'login', ...(stepUp ? { action: stepUpActionLabel(details.action) } : {}) };
      const base2 = { ...base, category: 'security' as const, showNetwork: false, changes, actions: SECURITY_ACTIONS };
      if (event.action === 'auth:approval-approve') {
        const typed = details.via === 'code';
        if (stepUp) {
          return { ...base2, type: 'security.request-approved', severity: 'info', title: `You approved a request from ${device}`, body: `${device} asked to ${what}. You ${typed ? 'approved it with the code from your other device' : 'approved it on your other device'}.` };
        }
        return { ...base2, type: 'security.sign-in-approved', severity: 'info', title: `You approved a sign-in from ${device}`, body: typed ? `A sign-in from ${device} was approved with the code from your other device.` : `A sign-in from ${device} was approved on your other device.` };
      }
      if (event.action === 'auth:approval-deny') {
        const mismatch = details.reason === 'number-mismatch';
        if (stepUp) {
          return { ...base2, type: 'security.request-denied', severity: 'critical', title: `You denied a request from ${device}`, body: `${mismatch ? 'The number picked did not match, so the' : 'The'} request from ${device} to ${what} was denied. If this was not you, someone may be using your account: change your password now.` };
        }
        return { ...base2, type: 'security.sign-in-denied', severity: 'critical', title: `You denied a sign-in from ${device}`, body: `${mismatch ? 'The number picked did not match, so the' : 'The'} sign-in from ${device} was denied. If this was not you, someone may know your password: change it now.` };
      }
      if (stepUp) {
        return { ...base2, type: 'security.request-blocked', severity: 'critical', title: `You blocked ${device}`, body: `The request from ${device} to ${what} was denied. The device was blocked and every session on it was signed out. If this was not you, someone may be using your account: change your password now.` };
      }
      return { ...base2, type: 'security.sign-in-blocked', severity: 'critical', title: `You blocked ${device}`, body: `A sign-in from ${device} was denied and the device was blocked. If this was not you, someone may know your password: change it now.` };
    }
    case 'auth:device-block':
    case 'auth:device-unblock': {
      // Blocking from a sign-in request already has its own, stronger notification.
      if (event.action === 'auth:device-block' && details.via === 'approval') return null;
      const device = asString(details.label) ?? 'a device';
      const blocked = event.action === 'auth:device-block';
      return { ...base, category: 'security', type: blocked ? 'security.device-blocked' : 'security.device-unblocked', severity: blocked ? 'info' : 'warning', title: blocked ? `You blocked ${device}` : `You unblocked ${device}`, body: blocked ? `${device} was signed out and can no longer sign in to your account.` : `${device} can sign in to your account again.`, changes: { device } };
    }
    case 'auth:passkey-add':
    case 'auth:passkey-remove': {
      if (event.outcome !== 'success') return null;
      const added = event.action === 'auth:passkey-add';
      const name = asString(details.name);
      const called = name ? `"${name}"` : 'A passkey';
      return {
        ...base,
        category: 'security',
        type: added ? 'security.passkey-added' : 'security.passkey-removed',
        severity: added ? 'info' : 'warning',
        title: added ? 'A passkey was added' : 'A passkey was removed',
        body: added ? `${called} can now be used to sign in to your account.` : `${called} can no longer be used to sign in to your account.`,
        changes: { passkey: name ?? null, action: added ? 'added' : 'removed' },
        actions: SECURITY_ACTIONS,
      };
    }
    case 'auth:inapp-authenticator-on':
    case 'auth:inapp-authenticator-off': {
      if (event.outcome !== 'success') return null;
      const on = event.action === 'auth:inapp-authenticator-on';
      return {
        ...base,
        category: 'security',
        type: on ? 'security.inapp-authenticator-on' : 'security.inapp-authenticator-off',
        severity: on ? 'warning' : 'info',
        title: on ? 'Your sign-in security changed: in-app authenticator turned on' : 'Your sign-in security changed: in-app authenticator turned off',
        body: on ? 'Your signed-in devices can now show a code that confirms it is you on another device or in a connected app.' : 'Your devices no longer show a verification code.',
        changes: { method: 'inapp', action: on ? 'added' : 'removed' },
      };
    }
    case 'auth:session-revoke': {
      const device = asString(details.device) ?? 'a device';
      return { ...base, category: 'security', type: 'security.session-revoked', severity: 'info', title: `Signed out of ${device}`, body: `The session on ${device} was ended from your account.`, changes: { session: 'revoked', device } };
    }
    case 'auth:sessions-revoke-others': {
      const count = typeof details.count === 'number' ? details.count : 0;
      return { ...base, category: 'security', type: 'security.sessions-revoked', severity: 'warning', title: 'You signed out of your other sessions', body: `${count} other session${count === 1 ? ' was' : 's were'} ended from your account.`, changes: { sessions: 'revoked', count } };
    }
    case 'users:approve':
      return { ...base, category: 'account', type: 'account.approved', severity: 'info', title: 'Welcome! Your account was approved', body: 'Your account was approved. You can use the system now.', changes: { roles: asStrings(details.roles) }, actions: [], showNetwork: false, dedicatedEmail: true };
    case 'auth:identity-link':
    case 'auth:identity-unlink': {
      const provider = PROVIDERS[String(details.provider)] ?? 'Social';
      const linked = event.action === 'auth:identity-link';
      return { ...base, category: 'security', type: linked ? 'security.identity-linked' : 'security.identity-unlinked', severity: 'warning', title: `${provider} account ${linked ? 'linked' : 'unlinked'}`, body: `A ${provider} account was ${linked ? 'linked to' : 'unlinked from'} your account.`, changes: { provider: details.provider ?? null, action: linked ? 'linked' : 'unlinked' } };
    }
    case 'auth:phone-verify':
    case 'auth:phone-change':
    case 'auth:email-verify':
    case 'auth:email-change': {
      if (event.outcome !== 'success') return null;
      if (event.action === 'auth:email-change' && details.stage === 'code-sent') return null;
      const email = event.action !== 'auth:phone-verify' && event.action !== 'auth:phone-change';
      return { ...base, category: 'account', type: 'account.contact-changed', severity: 'warning', title: 'Your contact details changed', body: event.action === 'auth:email-change' ? 'Your email address was changed.' : event.action === 'auth:email-verify' ? 'Your email address was verified.' : 'The phone number of your account was changed or verified.', changes: { what: email ? 'email' : 'phone' } };
    }
    case 'auth:recovery-decision': {
      const decision = asString(details.decision);
      if (decision !== 'approved' && decision !== 'rejected') return null;
      return { ...base, category: 'security', type: 'security.recovery-decided', severity: 'critical', title: `Your recovery request was ${decision}`, body: decision === 'approved' ? 'Two-step verification was removed from your account. Set it up again after signing in.' : 'Your account recovery request was rejected.', changes: { decision }, actions: ['review-security'], dedicatedEmail: true };
    }
    default:
      return null;
  }
}
