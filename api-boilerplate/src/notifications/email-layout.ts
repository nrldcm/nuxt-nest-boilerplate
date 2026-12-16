/**
 * The one design every email shares: brand on top, a card with the message, a short footer. The wording lives in templates.ts.
 * Email apps ignore most modern CSS, so this is tables with inline styles. The <style> block only adds dark mode and small
 * screens where they are supported. Colors are the web app's: zinc neutrals and the green of its theme.
 */
export interface EmailBrand {
  /** Shown next to the logo and in the footer. */
  name: string;
  /** Buttons, the logo tile and the line on top of the card, as #rrggbb. */
  color: string;
  /** An https image. Without one, a tile with the first letter of the name is drawn, which shows even when images are blocked. */
  logoUrl?: string | undefined;
  /** IANA time zone for times in emails. */
  timeZone: string;
}

export const DEFAULT_BRAND: EmailBrand = { name: 'Boilerplate', color: '#007F45', timeZone: 'UTC' };

export interface RenderedMessage {
  subject: string;
  text: string;
  html: string;
  sms: string | null;
}

export interface EmailContent {
  subject: string;
  /** The heading in the card; the subject when not given. */
  title?: string;
  greeting?: string;
  paragraphs: string[];
  code?: string;
  /** Facts shown as a small table, such as the device and time of a sign-in. Empty values are left out. */
  details?: [label: string, value: string][];
  action?: { label: string; url: string } | undefined;
  /** Closing advice under the message, such as what to do when it was not you. */
  note?: string;
  /** Why this person received the email. */
  reason: string;
  sms?: string | null;
}

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const oneLine = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();

const safeUrl = (url: string): string => (/^https?:\/\//i.test(url) ? url : '');

/** Name of the sender in `Name <address>`; the domain when there is only an address. */
export function brandNameFrom(emailFrom: string): string {
  const named = /^\s*"?([^"<]+?)"?\s*</.exec(emailFrom)?.[1]?.trim();
  return named || emailFrom.split('@')[1]?.replace(/>.*$/, '').trim() || DEFAULT_BRAND.name;
}

/** White or near-black, whichever is easier to read on the brand color (WCAG contrast). */
export function textOn(color: string): string {
  const channel = (start: number) => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return 1.05 / (luminance + 0.05) >= 4.5 ? '#ffffff' : '#18181b';
}

const FONT = "font-family:'Public Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

const STYLE = `
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:600px){.card{padding:24px 20px!important}.code{font-size:28px!important;letter-spacing:6px!important}}
@media (prefers-color-scheme:dark){
.page{background-color:#09090b!important}.card{background-color:#18181b!important;border-right-color:#27272a!important;border-bottom-color:#27272a!important;border-left-color:#27272a!important}
.strong{color:#fafafa!important}.text{color:#d4d4d8!important}.muted,.muted a{color:#a1a1aa!important}
.box{background-color:#27272a!important;border-color:#3f3f46!important}.line{border-color:#3f3f46!important}}`;

function brandHeader(brand: EmailBrand): string {
  const name = escapeHtml(brand.name);
  const logo = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" width="32" height="32" alt="" style="display:block;border:0;border-radius:6px">`
    : `<table ${TABLE}><tr><td width="32" height="32" align="center" valign="middle" bgcolor="${brand.color}" style="width:32px;height:32px;border-radius:6px;background-color:${brand.color};color:${textOn(brand.color)};font-size:16px;font-weight:700;line-height:32px;${FONT}">${escapeHtml([...brand.name][0]?.toUpperCase() ?? '')}</td></tr></table>`;
  return `<table ${TABLE}><tr><td style="padding-right:10px">${logo}</td><td class="strong" style="font-size:16px;font-weight:600;color:#18181b;${FONT}">${name}</td></tr></table>`;
}

function button(action: { label: string; url: string }, brand: EmailBrand): string {
  const url = escapeHtml(action.url);
  return (
    `<table ${TABLE} style="margin:24px 0 16px"><tr><td align="center" bgcolor="${brand.color}" style="border-radius:6px;background-color:${brand.color}">` +
    `<a href="${url}" style="display:inline-block;padding:11px 20px;font-size:15px;font-weight:600;line-height:20px;color:${textOn(brand.color)};text-decoration:none;border-radius:6px;${FONT}">${escapeHtml(action.label)}</a></td></tr></table>` +
    `<p class="muted" style="margin:0 0 16px;font-size:12px;line-height:18px;color:#71717a;word-break:break-all">If the button does not work, open this link:<br><a href="${url}" class="muted" style="color:#71717a">${url}</a></p>`
  );
}

function detailsTable(details: [string, string][]): string {
  const rows = details.map(([label, value], index) => {
    const line = index === 0 ? '' : 'border-top:1px solid #e4e4e7;';
    return `<tr><td class="muted line" valign="top" style="${line}padding:10px 12px;font-size:13px;line-height:20px;color:#71717a;white-space:nowrap;${FONT}">${escapeHtml(label)}</td><td class="strong line" valign="top" style="${line}padding:10px 12px 10px 4px;font-size:13px;line-height:20px;font-weight:600;color:#18181b;word-break:break-word;${FONT}">${escapeHtml(value)}</td></tr>`;
  });
  return `<table ${TABLE} width="100%" class="box" style="margin:0 0 16px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:8px;border-collapse:separate">${rows.join('')}</table>`;
}

export function renderEmail(input: EmailContent, brand: EmailBrand = DEFAULT_BRAND): RenderedMessage {
  const subject = oneLine(input.subject);
  const title = oneLine(input.title ?? input.subject);
  const details = (input.details ?? []).map(([label, value]): [string, string] => [label, oneLine(value)]).filter(([, value]) => value);
  const action = input.action && safeUrl(input.action.url) ? input.action : undefined;
  const promise = `${brand.name} will never ask you for your password or a code.`;

  const text = [
    input.greeting,
    ...input.paragraphs,
    input.code,
    details.map(([label, value]) => `${label}: ${value}`).join('\n'),
    action ? `${action.label}: ${action.url}` : undefined,
    input.note,
    `${input.reason}\n${promise}`,
  ]
    .filter((part): part is string => !!part)
    .join('\n\n');

  const paragraph = (value: string) => `<p class="text" style="margin:0 0 16px;font-size:15px;line-height:24px;color:#3f3f46">${escapeHtml(value)}</p>`;
  const card = [
    `<h1 class="strong" style="margin:0 0 16px;font-size:20px;line-height:28px;font-weight:700;color:#18181b">${escapeHtml(title)}</h1>`,
    input.greeting ? paragraph(input.greeting) : '',
    ...input.paragraphs.map(paragraph),
    input.code
      ? `<table ${TABLE} width="100%" style="margin:8px 0 24px"><tr><td class="box code strong" align="center" style="padding:18px 12px;background-color:#fafafa;border:1px solid #e4e4e7;border-radius:8px;font-size:32px;line-height:40px;font-weight:700;letter-spacing:8px;color:#18181b;${MONO}">${escapeHtml(input.code)}</td></tr></table>`
      : '',
    details.length > 0 ? detailsTable(details) : '',
    action ? button(action, brand) : '',
    input.note ? `<p class="muted line" style="margin:8px 0 0;padding-top:16px;border-top:1px solid #e4e4e7;font-size:13px;line-height:20px;color:#71717a">${escapeHtml(input.note)}</p>` : '',
  ].join('');

  const html = [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(subject)}</title><style>${STYLE}</style></head>`,
    `<body class="page" style="margin:0;padding:0;background-color:#f4f4f5;${FONT}">`,
    // The line inboxes show after the subject. A code is left out so it is not readable from a locked phone's preview.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(input.paragraphs[0] ?? '')}</div>`,
    `<table ${TABLE} width="100%" class="page" style="background-color:#f4f4f5"><tr><td align="center" style="padding:32px 16px">`,
    `<table ${TABLE} width="100%" style="max-width:560px;text-align:left"><tr><td style="padding:0 4px 20px">${brandHeader(brand)}</td></tr>`,
    `<tr><td class="card" style="padding:32px;background-color:#ffffff;border:1px solid #e4e4e7;border-top:3px solid ${brand.color};border-radius:8px;${FONT}">${card}</td></tr>`,
    `<tr><td class="muted" style="padding:20px 4px 0;font-size:12px;line-height:18px;color:#71717a;${FONT}">${escapeHtml(input.reason)}<br>${escapeHtml(promise)}</td></tr>`,
    '</table></td></tr></table></body></html>',
  ].join('');
  return { subject, text, html, sms: input.sms ?? null };
}
