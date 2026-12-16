import { DEFAULT_BRAND, oneLine, renderEmail, type EmailBrand, type EmailContent, type RenderedMessage } from './email-layout.js';

export type { RenderedMessage } from './email-layout.js';

export const TEMPLATE_NAMES = [
  'otp',
  'password-reset',
  'password-changed',
  'verify-email',
  'signup-received-admin',
  'signup-duplicate',
  'account-approved',
  'account-rejected',
  'new-device-login',
  'mfa-changed',
  'recovery-request-admin',
  'recovery-decision',
  'notification',
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

type Data = Record<string, unknown>;

function str(data: Data, key: string, fallback = ''): string {
  const value = data[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}

const hello = (data: Data) => (str(data, 'firstName') ? `Hi ${oneLine(str(data, 'firstName'))},` : 'Hello,');
const link = (label: string, url: string) => (url ? { label, url } : undefined);
const IGNORE = "If you didn't request this, you can ignore this email.";
const REQUESTED = 'You received this email because this address was used on our site.';
const SECURITY = 'You received this email because it is about the security of your account.';
const ACCOUNT = 'You received this email because you have an account with us.';
const ADMIN = 'You received this email because you can review these requests.';

/** `Dec 15, 2026, 12:09 PM GMT+8`; a value that is not a date is shown as it is. */
function when(value: string, timeZone: string): string {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short' }).format(date);
}

const PURPOSES: Record<string, string> = {
  login: 'sign in',
  step_up: 'confirm a sensitive action',
  verify_phone: 'verify your phone number',
  verify_email: 'verify your email address',
};

/** The wording of every message. How it looks is decided once, in email-layout.ts. */
const BUILDERS: Record<TemplateName, (data: Data, brand: EmailBrand) => EmailContent> = {
  otp: (d) => {
    const minutes = str(d, 'minutes', '5');
    return {
      subject: 'Your verification code',
      greeting: hello(d),
      paragraphs: [`Use this code to ${PURPOSES[str(d, 'purpose')] ?? 'continue'}. It expires in ${minutes} minutes and works once.`],
      code: str(d, 'code'),
      note: `Never share this code with anyone. ${IGNORE}`,
      reason: REQUESTED,
      sms: `${str(d, 'code')} is your verification code. It expires in ${minutes} minutes. Never share it.`,
    };
  },
  'password-reset': (d) => ({
    subject: 'Reset your password',
    greeting: hello(d),
    paragraphs: [`We received a request to reset your password. The link works once and expires in ${str(d, 'minutes', '30')} minutes.`],
    action: link('Reset password', str(d, 'link')),
    note: IGNORE,
    reason: REQUESTED,
  }),
  'password-changed': (d) => ({
    subject: 'Your password was changed',
    greeting: hello(d),
    paragraphs: ['The password of your account was just changed and every session was signed out.', "If this wasn't you, reset your password now."],
    action: link("This wasn't me", str(d, 'resetLink')),
    reason: SECURITY,
    sms: 'Your password was changed. If this was not you, reset it now and contact support.',
  }),
  'verify-email': (d) => ({
    subject: 'Verify your email address',
    greeting: hello(d),
    paragraphs: ['Confirm your email address to continue. The link works once and expires in 24 hours.'],
    action: link('Verify email', str(d, 'link')),
    note: IGNORE,
    reason: REQUESTED,
  }),
  'signup-received-admin': (d) => ({
    subject: 'New sign-up waiting for approval',
    paragraphs: ['Someone verified their email address and is waiting for your approval.'],
    details: [['Name', str(d, 'applicantName')], ['Email', str(d, 'applicantEmail')]],
    action: link('Review sign-ups', str(d, 'reviewLink')),
    reason: ADMIN,
  }),
  'signup-duplicate': (d) => ({
    subject: 'Someone tried to create an account with your email',
    title: 'You already have an account',
    greeting: hello(d),
    paragraphs: ['Someone tried to sign up with your email address, but you already have an account.', 'If it was you, sign in or reset your password. If not, no action is needed.'],
    action: link('Reset password', str(d, 'resetLink')),
    reason: REQUESTED,
  }),
  'account-approved': (d) => ({
    subject: 'Welcome! Your account was approved',
    greeting: hello(d),
    paragraphs: ['Your account was approved. You can sign in now.'],
    action: link('Sign in', str(d, 'loginLink')),
    reason: ACCOUNT,
    sms: 'Welcome! Your account was approved. You can sign in now.',
  }),
  'account-rejected': (d) => ({
    subject: 'Your sign-up was not approved',
    greeting: hello(d),
    paragraphs: ['Your sign-up request was not approved.'],
    details: [['Reason', str(d, 'reason')]],
    reason: REQUESTED,
  }),
  'new-device-login': (d, brand) => ({
    subject: 'New sign-in to your account',
    greeting: hello(d),
    paragraphs: ['Your account was just used to sign in on a new device.'],
    details: [['Device', str(d, 'device', 'Unknown device')], ['Location', str(d, 'location')], ['IP address', str(d, 'ip', 'Unknown')], ['Time', when(str(d, 'time'), brand.timeZone)]],
    action: link("This wasn't me", str(d, 'notMeLink')),
    note: "If this was you, you don't need to do anything. If not, reset your password and sign out everywhere.",
    reason: SECURITY,
  }),
  'mfa-changed': (d) => ({
    subject: 'Your sign-in security changed',
    greeting: hello(d),
    paragraphs: ['A change was made to how you sign in.'],
    details: [['Change', capitalize(str(d, 'change'))]],
    action: link("This wasn't me", str(d, 'notMeLink')),
    note: "If this was you, you don't need to do anything. If not, reset your password now.",
    reason: SECURITY,
  }),
  'recovery-request-admin': (d) => ({
    subject: 'Account recovery request',
    paragraphs: ['Someone lost access to their two-step verification and asked for a reset. Make sure the request is really from them before you approve it.'],
    details: [['Name', str(d, 'userName')], ['Email', str(d, 'userEmail')], ['Reason', str(d, 'reason')]],
    action: link('Review request', str(d, 'reviewLink')),
    reason: ADMIN,
  }),
  'recovery-decision': (d) => {
    const approved = str(d, 'decision') === 'approved';
    return {
      subject: approved ? 'Your recovery request was approved' : 'Your recovery request was rejected',
      greeting: hello(d),
      paragraphs: approved
        ? ['Your recovery request was approved. Two-step verification was removed from your account: sign in and set it up again.', 'Until you do, we may send a code to this email address when you sign in.']
        : ['Your recovery request was rejected. Contact your administrator if you need help.'],
      action: approved ? link('Sign in', str(d, 'loginLink')) : undefined,
      reason: SECURITY,
      sms: approved ? 'Your recovery request was approved. Sign in and set up two-step verification again.' : 'Your recovery request was rejected.',
    };
  },
  notification: (d) => ({
    subject: str(d, 'title', 'Notification'),
    greeting: hello(d),
    paragraphs: str(d, 'body').split(/\n{2,}/).filter(Boolean),
    action: link("This wasn't me", str(d, 'notMeLink')),
    reason: ACCOUNT,
    sms: `${str(d, 'title')}. ${str(d, 'body')}`.slice(0, 300),
  }),
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export function isTemplate(name: string): name is TemplateName {
  return (TEMPLATE_NAMES as readonly string[]).includes(name);
}

export function renderTemplate(name: string, data: Data, brand: EmailBrand = DEFAULT_BRAND): RenderedMessage {
  if (!isTemplate(name)) throw new Error(`Unknown notification template "${name}"`);
  return renderEmail(BUILDERS[name](data, brand), brand);
}
