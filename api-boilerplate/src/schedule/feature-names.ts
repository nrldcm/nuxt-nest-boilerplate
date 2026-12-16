const NAMES: Record<string, string> = {
  'auth.password': 'Password sign-in',
  'auth.social.google': 'Google sign-in',
  'auth.social.facebook': 'Facebook sign-in',
  'auth.passkey': 'Passkey sign-in',
  'auth.signup': 'Sign-up',
  'auth.password-reset': 'Password reset',
  'auth.recovery': 'Account recovery',
  'mfa.sms': 'Text-message codes',
  'mfa.email': 'Email codes',
  'mfa.totp': 'Authenticator app codes',
  'mfa.backup': 'Backup codes',
  'mfa.passkey': 'Passkeys',
  'mfa.inapp': 'In-app authenticator',
  'notifications.email': 'Email messages',
  'notifications.sms': 'Text messages',
};

/** The plain name users know a feature by. A feature added by an app falls back to its key written as words. */
export function featureName(key: string): string {
  const known = NAMES[key];
  if (known) return known;
  const words = (key.split('.').pop() ?? key).replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
