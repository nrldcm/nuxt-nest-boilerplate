import { GENERIC_STEP_UP_LABEL, parseStepUpAction, STEP_UP_ACTIONS, STEP_UP_ACTION_LABELS, stepUpActionLabel, stepUpActionPhrase } from './step-up-actions.js';

describe('step-up actions', () => {
  it('names every sensitive action the app asks a check for', () => {
    for (const key of [
      'sessions.revoke',
      'sessions.revokeOthers',
      'auth.changePassword',
      'auth.mfaDisable',
      'auth.mfaEnroll',
      'auth.mfaRecoveryCodes',
      'auth.identityUnlink',
      'auth.phoneStart',
      'auth.emailStart',
      'users.resetPassword',
      'users.delete',
      'users.revokeSession',
      'recovery.approve',
      'ssoClients.create',
      'ssoClients.rotateSecret',
      'ssoClients.delete',
      'auth.deviceUnblock',
      'system.configChange',
      'system.restart',
      'passkeys.registerOptions',
      'passkeys.remove',
    ]) {
      expect(STEP_UP_ACTIONS).toContain(key);
    }
  });

  it('gives each action a plain label that starts with a capital and has no technical words', () => {
    expect(new Set(STEP_UP_ACTIONS).size).toBe(STEP_UP_ACTIONS.length);
    for (const action of STEP_UP_ACTIONS) {
      const label = STEP_UP_ACTION_LABELS[action];
      expect(label).toMatch(/^[A-Z][a-z]/);
      expect(label).not.toMatch(/[._:]|\bSSO\b|\bAPI\b|\bMFA\b|\bid\b/);
      expect(label.length).toBeLessThanOrEqual(60);
    }
    expect(stepUpActionLabel('sessions.revoke')).toBe('Sign out of another session');
    expect(stepUpActionLabel('auth.changePassword')).toBe('Change your password');
    expect(stepUpActionLabel('users.delete')).toBe('Delete a user');
    expect(stepUpActionLabel('system.configChange')).toBe('Change system settings');
  });

  it('turns anything that is not on the list into a generic label, never the text it was given', () => {
    for (const value of ['', 'drop table', '<b>x</b>', 'sessions.revoke ', 'constructor', '__proto__', 'toString', 42, null, undefined, {}, ['sessions.revoke']]) {
      expect(parseStepUpAction(value)).toBeNull();
      expect(stepUpActionLabel(value)).toBe(GENERIC_STEP_UP_LABEL);
    }
    expect(parseStepUpAction('users.delete')).toBe('users.delete');
  });

  it('reads well in the middle of a sentence', () => {
    expect(stepUpActionPhrase('sessions.revoke')).toBe('sign out of another session');
    expect(stepUpActionPhrase('nonsense')).toBe('make a sensitive change');
  });
});
