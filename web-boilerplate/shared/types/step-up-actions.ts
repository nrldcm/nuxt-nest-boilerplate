/**
 * What a step-up check is for. The key is the name of the RPC operation that needs the check. The page that asks and the
 * other device that answers show the same plain label, so the person sees exactly what they approve.
 *
 * Every operation that sets `stepUp` in server/rpc needs an entry here (tests/unit/step-up-actions.test.ts keeps the
 * two in step). The API keeps the same list in src/auth/step-up-actions.ts and shows anything else as a sensitive change.
 */
export const STEP_UP_ACTION_LABELS = {
  'sessions.revoke': 'Sign out of another session',
  'sessions.revokeOthers': 'Sign out of all your other sessions',
  'auth.changePassword': 'Change your password',
  'auth.mfaEnroll': 'Set up an authenticator app',
  'auth.mfaConfirm': 'Finish setting up an authenticator app',
  'auth.mfaRecoveryCodes': 'Get new recovery codes',
  'auth.mfaDisable': 'Turn off your authenticator app',
  'auth.oauthStart': 'Link a social account',
  'auth.identityUnlink': 'Unlink a social account',
  'auth.phoneStart': 'Change your phone number',
  'auth.emailStart': 'Change your email address',
  'auth.deviceUnblock': 'Unblock a device',
  'auth.inappEnable': 'Turn on the in-app authenticator',
  'passkeys.registerOptions': 'Add a passkey',
  'passkeys.remove': 'Remove a passkey',
  'users.resetPassword': 'Reset the password of a user',
  'users.delete': 'Delete a user',
  'users.revokeSession': 'Sign a user out of a session',
  'recovery.approve': 'Approve an account recovery',
  'ssoClients.create': 'Create a single sign-on app',
  'ssoClients.rotateSecret': 'Create a new secret for a single sign-on app',
  'ssoClients.delete': 'Delete a single sign-on app',
  'system.configChange': 'Change system settings',
  'system.versionRestore': 'Restore earlier system settings',
  'system.versionApprove': 'Approve a change to the system settings',
  'system.versionReject': 'Reject a change to the system settings',
  'system.restart': 'Restart the system',
  'system.activityCreate': 'Schedule a system activity',
  'system.activityUpdate': 'Change a scheduled system activity',
  'system.activityCancel': 'Cancel a scheduled system activity',
  'system.activityApprove': 'Approve a scheduled system activity',
  'settings.updateRetention': 'Change how long audit data is kept'
} as const

export type StepUpAction = keyof typeof STEP_UP_ACTION_LABELS

/** Shown when the action is not known. */
export const GENERIC_STEP_UP_LABEL = 'Make a sensitive change'

const KNOWN: ReadonlySet<string> = new Set(Object.keys(STEP_UP_ACTION_LABELS))

/** The key when it is on the list, otherwise undefined. Never echoes what it was given. */
export function parseStepUpAction(value: unknown): StepUpAction | undefined {
  return typeof value === 'string' && KNOWN.has(value) ? value as StepUpAction : undefined
}

/** The plain label of an action; a missing or unknown one gets the generic label. */
export function stepUpActionLabel(value: unknown): string {
  const action = parseStepUpAction(value)
  return action ? STEP_UP_ACTION_LABELS[action] : GENERIC_STEP_UP_LABEL
}
