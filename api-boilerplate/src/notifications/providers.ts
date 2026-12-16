export interface EmailMessage {
  id: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface SmsMessage {
  id: string;
  to: string;
  text: string;
}

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface EmailProvider {
  readonly name: 'resend' | 'sendgrid' | 'outbox';
  send(message: EmailMessage): Promise<void>;
}

export interface SmsProvider {
  readonly name: 'semaphore' | 'twilio' | 'outbox';
  send(message: SmsMessage): Promise<void>;
}

type FetchLike = typeof fetch;
const TIMEOUT_MS = 10_000;

const retryableStatus = (status: number): boolean => status === 408 || status === 425 || status === 429 || status >= 500;
const clip = (value: string, max = 300): string => value.replace(/\s+/g, ' ').slice(0, max);

async function call(provider: string, fetchFn: FetchLike, url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  } catch (error) {
    throw new ProviderError(provider, `${provider} request failed: ${error instanceof Error ? error.name : 'error'}`, true);
  }
  const raw = await response.text().catch(() => '');
  let body: unknown = raw;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  if (!response.ok) {
    const detail = typeof body === 'string' ? body : JSON.stringify(body);
    throw new ProviderError(provider, `${provider} responded ${response.status}: ${clip(detail ?? '')}`, retryableStatus(response.status));
  }
  return { status: response.status, body };
}

export function parseAddress(from: string): { name?: string; email: string } {
  const match = from.match(/^\s*(?:"?([^"<]*?)"?\s*)?<([^<>]+)>\s*$/);
  if (!match) return { email: from.trim() };
  const name = match[1]?.trim();
  return { ...(name ? { name } : {}), email: match[2]!.trim() };
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend' as const;
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    await call(this.name, this.fetchFn, 'https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': message.id,
      },
      body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, html: message.html, text: message.text }),
    });
  }
}

export class SendGridEmailProvider implements EmailProvider {
  readonly name = 'sendgrid' as const;
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    await call(this.name, this.fetchFn, 'https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: message.to }] }],
        from: parseAddress(this.from),
        subject: message.subject,
        content: [
          { type: 'text/plain', value: message.text },
          { type: 'text/html', value: message.html },
        ],
      }),
    });
  }
}

export class SemaphoreSmsProvider implements SmsProvider {
  readonly name = 'semaphore' as const;
  constructor(
    private readonly apiKey: string,
    private readonly senderName: string | undefined,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async send(message: SmsMessage): Promise<void> {
    const form = new URLSearchParams({ apikey: this.apiKey, number: message.to.replace(/^\+/, ''), message: message.text });
    if (this.senderName) form.set('sendername', this.senderName);
    const { body } = await call(this.name, this.fetchFn, 'https://api.semaphore.co/api/v4/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const results = Array.isArray(body) ? (body as { status?: unknown }[]) : [];
    if (results.length === 0 || results.every((r) => /^(failed|refunded)$/i.test(String(r.status ?? '')))) {
      throw new ProviderError(this.name, `semaphore did not accept the message: ${clip(JSON.stringify(body))}`, false);
    }
  }
}

export class TwilioSmsProvider implements SmsProvider {
  readonly name = 'twilio' as const;
  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    private readonly from: string,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  async send(message: SmsMessage): Promise<void> {
    const form = new URLSearchParams({ To: message.to, Body: message.text });
    form.set(/^MG[0-9a-f]{32}$/i.test(this.from) ? 'MessagingServiceSid' : 'From', this.from);
    await call(this.name, this.fetchFn, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });
  }
}

/** Dev provider: the message is only kept in notification_outbox, nothing leaves the process. */
export class OutboxEmailProvider implements EmailProvider {
  readonly name = 'outbox' as const;
  async send(): Promise<void> {}
}

export class OutboxSmsProvider implements SmsProvider {
  readonly name = 'outbox' as const;
  async send(): Promise<void> {}
}
