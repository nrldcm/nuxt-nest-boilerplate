import { describePermission } from '../access-control/permissions.js';

/** Plain words for the readable audit trail: field names, kinds of thing, setting sections and feature switches. */

export function humanize(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._:-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

const FIELD_LABELS: Record<string, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone number',
  department: 'Department',
  status: 'Status',
  roles: 'Roles',
  password: 'Password',
  signInLock: 'Sign-in lock',
  twoStepVerification: 'Two-step verification',
  name: 'Name',
  description: 'Description',
  level: 'Level',
  permissions: 'What the role can do',
  effect: 'Effect',
  actions: 'Actions',
  conditions: 'Conditions',
  fields: 'Fields',
  enabled: 'Turned on',
  type: 'Type',
  redirectUris: 'Return addresses',
  postLogoutRedirectUris: 'Sign-out return addresses',
  allowedScopes: 'What the app may read',
  clientSecret: 'Secret',
  trust: 'Trusted device',
  access: 'Access',
  deviceName: 'Device name',
  device: 'Device',
  session: 'Session',
  otherSessions: 'Other sessions signed in',
  title: 'Title',
  startsAt: 'Starts',
  endsAt: 'Ends',
  audience: 'Who it affects',
  impact: 'Impact',
  timezone: 'Time zone',
  payload: 'Details',
  approval: 'Approval',
  message: 'Message',
  until: 'Until',
  auditTrailDays: 'Keep the audit trail for',
  auditLogsDays: 'Keep audit logs and request logs for',
  'signup.enabled': 'Sign-up open to everyone',
  'signup.requireApproval': 'Approval needed for new accounts',
  'signup.requireEmailVerification': 'Email check needed for new accounts',
  'notifications.newDeviceAlerts': 'Alerts for sign-ins from new devices',
  'notifications.allowUserOptOut': 'People may turn notifications off',
  'notifications.onboardingSms': 'Welcome text message',
  'notifications.inApp': 'In-app notifications',
  'notifications.email': 'Email notifications',
  'notifications.sms': 'Text message notifications',
  'maintenance.enabled': 'Maintenance mode',
  'maintenance.message': 'Maintenance message',
  'maintenance.startsAt': 'Maintenance starts',
  'maintenance.endsAt': 'Maintenance ends',
  'maintenance.allowRoles': 'Roles that can still sign in',
  'retention.auditTrailDays': 'Keep the audit trail for',
  'retention.auditLogsDays': 'Keep audit logs and request logs for',
  'mfa.rememberDeviceDays': 'Days a device is remembered',
};

const CONTEXT_LABELS: Record<string, string> = { login: 'signing in', sensitive: 'sensitive actions' };

/** A field of a change as people read it. `key` is what the writer stored. */
export function fieldLabel(key: string): string {
  const known = FIELD_LABELS[key];
  if (known) return known;
  const context = /^mfa\.contexts\.(login|sensitive)\.(required|allowedMethods)$/.exec(key);
  if (context) {
    const where = CONTEXT_LABELS[context[1]!]!;
    return context[2] === 'required' ? `Two-step verification required for ${where}` : `Verification methods allowed for ${where}`;
  }
  return humanize(key.split('.').pop() ?? key);
}

const FEATURE_LABELS: Record<string, string> = {
  'auth.password': 'Password sign-in',
  'auth.social.google': 'Sign in with Google',
  'auth.social.facebook': 'Sign in with Facebook',
  'auth.passkey': 'Sign in with a passkey',
  'auth.signup': 'Sign-up',
  'auth.password-reset': 'Password reset',
  'auth.recovery': 'Account recovery',
  'auth.sso': 'Single sign-on',
  'mfa.sms': 'Verification by text message',
  'mfa.email': 'Verification by email',
  'mfa.totp': 'Verification by authenticator app',
  'mfa.backup': 'Verification by backup code',
  'mfa.approve': 'Verification by approving on another device',
  'mfa.passkey': 'Verification by passkey',
  'mfa.inapp': 'Verification by the in-app authenticator',
  'notifications.email': 'Email notifications',
  'notifications.sms': 'Text message notifications',
};

export const featureLabel = (key: string): string => FEATURE_LABELS[key] ?? humanize(key.replace(/\./g, ' '));

const SECTION_LABELS: Record<string, string> = {
  'security.mfa': 'Two-step verification settings',
  signup: 'Sign-up settings',
  notifications: 'Notification settings',
  features: 'Feature switches',
  maintenance: 'Maintenance mode',
  retention: 'Data retention',
};
export const settingsSectionLabel = (key: string): string => SECTION_LABELS[key] ?? humanize(key);

/** The kind of thing an entry is about, in a few words. */
export const TARGET_TYPES: Record<string, { label: string; article: string }> = {
  users: { label: 'Account', article: 'an' },
  roles: { label: 'Role', article: 'a' },
  policies: { label: 'Access policy', article: 'an' },
  settings: { label: 'Setting', article: 'a' },
  'sso-clients': { label: 'Connected app', article: 'a' },
  system: { label: 'System', article: 'a' },
  device: { label: 'Device', article: 'a' },
};

export const targetTypeLabel = (type: string | null): string => (type ? (TARGET_TYPES[type]?.label ?? humanize(type)) : 'Other');

/** What a role permission or policy action is called. */
export const actionLabel = describePermission;

/** A setting value for the trail: true/false of a switch read as On/Off. */
export const onOff = (value: boolean): string => (value ? 'On' : 'Off');
