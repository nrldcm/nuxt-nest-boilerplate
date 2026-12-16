import { brandNameFrom, DEFAULT_BRAND, renderEmail, textOn } from './email-layout.js';
import { renderTemplate, TEMPLATE_NAMES } from './templates.js';

const base = { subject: 'Subject', paragraphs: ['Hello there.'], reason: 'You have an account.' };

describe('email layout', () => {
  it('gives every template the same frame: brand, card, reason and the never-ask line', () => {
    const brand = { name: 'Acme', color: '#123abc', timeZone: 'UTC' };
    for (const name of TEMPLATE_NAMES) {
      const { html, text, subject } = renderTemplate(name, { firstName: 'Juan', title: 'Title', body: 'Body' }, brand);
      expect(subject, name).not.toBe('');
      expect(html.match(/class="card"/g), name).toHaveLength(1);
      expect(html.match(/<h1/g), name).toHaveLength(1);
      expect(html, name).toContain('border-top:3px solid #123abc');
      for (const part of [html, text]) {
        expect(part, name).toContain('Acme will never ask you for your password or a code.');
        expect(part, name).toContain('You received this email because');
      }
      expect(html, name).not.toMatch(/undefined|null|<script|<link|@import/);
    }
  });

  it('escapes everything that comes from data', () => {
    const { html } = renderEmail(
      { ...base, subject: '<b>s</b>', greeting: '<i>g</i>', paragraphs: ['<u>p</u>'], code: '<c>', details: [['<l>', '"><img src=x>']], note: '<n>', action: { label: '<a>', url: 'https://example.com/?a="><script>' } },
      { ...DEFAULT_BRAND, name: '<brand>' },
    );
    expect(html).not.toMatch(/<(b|i|u|c|l|n|brand|script|img)>|<img/);
    expect(html).toContain('&lt;brand&gt;');
  });

  it('refuses links that are not http or https', () => {
    const { html, text } = renderEmail({ ...base, action: { label: 'Go', url: 'javascript:alert(1)' } });
    expect(html + text).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
  });

  it('keeps a code out of the line inboxes preview', () => {
    const { html, subject } = renderTemplate('otp', { code: '482913', purpose: 'login' });
    expect(subject).not.toContain('482913');
    expect(/<div style="display:none.*?<\/div>/.exec(html)![0]).not.toContain('482913');
    expect(html.match(/482913/g)).toHaveLength(1);
  });

  it('leaves out empty details and keeps each on one line', () => {
    const { html, text } = renderEmail({ ...base, details: [['Device', 'Edge\r\non Windows'], ['Location', '']] });
    expect(text).toContain('Device: Edge on Windows');
    expect(html + text).not.toContain('Location');
  });

  it('shows the sign-in time in the configured time zone', () => {
    const { text } = renderTemplate('new-device-login', { device: 'Edge', ip: '1.2.3.4', time: '2026-12-15T04:09:00Z' }, { ...DEFAULT_BRAND, timeZone: 'Asia/Manila' });
    expect(text).toMatch(/Time: Dec 15, 2026, 12:09\sPM GMT\+8/);
  });

  it('draws a letter tile, or the logo when there is one', () => {
    expect(renderEmail(base).html).not.toContain('<img');
    expect(renderEmail(base, { ...DEFAULT_BRAND, logoUrl: 'https://example.com/logo.png' }).html).toContain('<img src="https://example.com/logo.png"');
  });

  it('picks readable text for the brand color', () => {
    expect(textOn('#007F45')).toBe('#ffffff');
    expect(textOn('#00DC82')).toBe('#18181b');
    expect(textOn('#ffffff')).toBe('#18181b');
  });

  it.each([
    ['Boilerplate <no-reply@example.com>', 'Boilerplate'],
    ['"Acme, Inc." <a@acme.com>', 'Acme, Inc.'],
    ['a@acme.com', 'acme.com'],
    ['<a@acme.com>', 'acme.com'],
    ['', 'Boilerplate'],
  ])('reads the brand name from %s', (from, name) => expect(brandNameFrom(from)).toBe(name));
});
