export const CORE_FEATURE_KEYS = [
  'auth.password',
  'auth.social.google',
  'auth.social.facebook',
  'auth.passkey',
  'auth.signup',
  'auth.password-reset',
  'auth.recovery',
  'auth.sso',
  'mfa.sms',
  'mfa.email',
  'mfa.totp',
  'mfa.backup',
  'mfa.approve',
  'mfa.passkey',
  'mfa.inapp',
  'notifications.email',
  'notifications.sms',
] as const;

export type CoreFeatureKey = (typeof CORE_FEATURE_KEYS)[number];

const catalog = new Set<string>(CORE_FEATURE_KEYS);

/** Apps built on the boilerplate add their own switches, for example `payments.transfer`, once at startup. */
export function registerFeatureKeys(...keys: string[]): void {
  for (const key of keys) {
    if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(key)) throw new Error(`Invalid feature key "${key}"`);
    catalog.add(key);
  }
}

export const isFeatureKey = (key: string): boolean => catalog.has(key);
export const featureKeys = (): string[] => [...catalog];
