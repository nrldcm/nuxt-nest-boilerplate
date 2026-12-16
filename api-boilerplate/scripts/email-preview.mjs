// Writes every email with sample data into one page, using the branding of your .env: npm run email:preview
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');
const fromDist = (path) => import(pathToFileURL(join(root, 'dist', path)).href);
if (!existsSync(join(root, 'dist/notifications/email-layout.js'))) {
  console.error('Build the API first: npm run build');
  process.exit(1);
}
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const { renderTemplate, TEMPLATE_NAMES } = await fromDist('notifications/templates.js');
const { brandNameFrom, DEFAULT_BRAND, escapeHtml } = await fromDist('notifications/email-layout.js');

const env = process.env;
const brand = {
  name: env.EMAIL_BRAND_NAME || brandNameFrom(env.EMAIL_FROM || 'Boilerplate <no-reply@example.com>'),
  color: env.EMAIL_BRAND_COLOR || DEFAULT_BRAND.color,
  logoUrl: env.EMAIL_LOGO_URL || undefined,
  timeZone: env.SCHEDULE_DEFAULT_TIMEZONE || 'Asia/Manila',
};
const web = (env.WEB_BASE_URL || 'http://localhost:3001').replace(/\/$/, '');
const firstName = 'Juan';
const samples = {
  otp: { firstName, code: '482913', purpose: 'login', minutes: 5 },
  'password-reset': { firstName, minutes: 30, link: `${web}/reset-password#token=sample` },
  'password-changed': { firstName, resetLink: `${web}/forgot-password` },
  'verify-email': { firstName, link: `${web}/verify-email#token=sample` },
  'signup-received-admin': { applicantName: 'Maria Santos', applicantEmail: 'maria@example.com', reviewLink: `${web}/users` },
  'signup-duplicate': { firstName, resetLink: `${web}/forgot-password` },
  'account-approved': { firstName, loginLink: `${web}/login` },
  'account-rejected': { firstName, reason: 'We could not confirm your details.' },
  'new-device-login': { firstName, device: 'Firefox on Windows', ip: '203.0.113.10', time: new Date().toISOString(), notMeLink: `${web}/forgot-password` },
  'mfa-changed': { firstName, change: 'authenticator app added', notMeLink: `${web}/forgot-password` },
  'recovery-request-admin': { userName: 'Juan Dela Cruz', userEmail: 'juan@example.com', reason: 'I lost my phone.', reviewLink: `${web}/users/recovery-requests` },
  'recovery-decision': { firstName, decision: 'approved', loginLink: `${web}/login` },
  notification: { firstName, title: 'Planned maintenance', body: 'The site will be unavailable on Dec 20 from 1:00 AM to 2:00 AM while we install an update.' },
};

const sections = TEMPLATE_NAMES.map((name) => {
  const message = renderTemplate(name, samples[name] ?? {}, brand);
  const sms = message.sms ? `<p><b>Text message:</b> ${escapeHtml(message.sms)}</p>` : '';
  return `<section><h2>${escapeHtml(message.subject)}</h2><small>${name}</small><iframe sandbox title="${escapeHtml(message.subject)}" srcdoc="${escapeHtml(message.html)}"></iframe>${sms}</section>`;
});
const file = join(tmpdir(), 'email-preview.html');
writeFileSync(
  file,
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Email preview</title><style>:root{color-scheme:light dark}body{font:14px system-ui;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,440px),1fr));gap:24px}h2{font-size:15px;margin:0}small{opacity:.65}iframe{width:100%;height:620px;border:1px solid #8884;border-radius:8px;margin-top:8px}</style><h1>Email preview</h1><p>Sample data only. Your system's light or dark mode applies.</p><main>${sections.join('')}</main></html>`,
);
console.log(`Open ${file}`);
