import {
  OutboxEmailProvider,
  OutboxSmsProvider,
  ProviderError,
  ResendEmailProvider,
  SemaphoreSmsProvider,
  SendGridEmailProvider,
  TwilioSmsProvider,
  parseAddress,
} from './providers.js';

const reply = (status: number, body: unknown) =>
  vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

const mail = { id: 'm1', to: 'ana@example.com', subject: 'Hi', text: 'text', html: '<p>html</p>' };
const sms = { id: 's1', to: '+639171234567', text: 'code 123456' };

const request = (fetchFn: ReturnType<typeof reply>) => {
  const [url, init] = fetchFn.mock.calls[0]!;
  return { url: String(url), init: init!, headers: init!.headers as Record<string, string> };
};

async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
}

describe('parseAddress', () => {
  it('splits a display name from the address', () => {
    expect(parseAddress('App <no-reply@example.com>')).toEqual({ name: 'App', email: 'no-reply@example.com' });
    expect(parseAddress('"My App" <no-reply@example.com>')).toEqual({ name: 'My App', email: 'no-reply@example.com' });
    expect(parseAddress('no-reply@example.com')).toEqual({ email: 'no-reply@example.com' });
  });
});

describe('ResendEmailProvider', () => {
  it('posts the message with the key and an idempotency key', async () => {
    const fetchFn = reply(200, { id: 'x' });
    await new ResendEmailProvider('re_key', 'App <a@example.com>', fetchFn).send(mail);
    const { url, init, headers } = request(fetchFn);
    expect(url).toBe('https://api.resend.com/emails');
    expect(headers.Authorization).toBe('Bearer re_key');
    expect(headers['Idempotency-Key']).toBe('m1');
    expect(JSON.parse(init.body as string)).toEqual({ from: 'App <a@example.com>', to: ['ana@example.com'], subject: 'Hi', html: '<p>html</p>', text: 'text' });
  });

  it.each([429, 500, 503])('marks %i as retryable', async (status) => {
    const error = await failure(new ResendEmailProvider('k', 'a@example.com', reply(status, { message: 'later' })).send(mail));
    expect(error.retryable).toBe(true);
    expect(error.message).toContain(String(status));
  });

  it.each([400, 401, 422])('marks %i as permanent', async (status) => {
    expect((await failure(new ResendEmailProvider('k', 'a@example.com', reply(status, { message: 'no' })).send(mail))).retryable).toBe(false);
  });

  it('treats a network error as retryable without leaking details', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('connect ECONNREFUSED secret-host');
    });
    const error = await failure(new ResendEmailProvider('k', 'a@example.com', fetchFn as unknown as typeof fetch).send(mail));
    expect(error.retryable).toBe(true);
    expect(error.message).not.toContain('secret-host');
  });

  it('never puts the API key in an error', async () => {
    const error = await failure(new ResendEmailProvider('re_super_secret', 'a@example.com', reply(500, 'boom')).send(mail));
    expect(error.message).not.toContain('re_super_secret');
  });
});

describe('SendGridEmailProvider', () => {
  it('uses the v3 mail send shape with a parsed from address', async () => {
    const fetchFn = reply(202, '');
    await new SendGridEmailProvider('SG.key', 'App <a@example.com>', fetchFn).send(mail);
    const { url, init, headers } = request(fetchFn);
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(headers.Authorization).toBe('Bearer SG.key');
    const body = JSON.parse(init.body as string);
    expect(body.from).toEqual({ name: 'App', email: 'a@example.com' });
    expect(body.personalizations).toEqual([{ to: [{ email: 'ana@example.com' }] }]);
    expect(body.content.map((c: { type: string }) => c.type)).toEqual(['text/plain', 'text/html']);
  });

  it('reports 5xx as retryable and 4xx as permanent', async () => {
    expect((await failure(new SendGridEmailProvider('k', 'a@example.com', reply(502, 'bad')).send(mail))).retryable).toBe(true);
    expect((await failure(new SendGridEmailProvider('k', 'a@example.com', reply(403, 'no')).send(mail))).retryable).toBe(false);
  });
});

describe('SemaphoreSmsProvider', () => {
  it('sends a form with the number without the plus sign', async () => {
    const fetchFn = reply(200, [{ message_id: 1, status: 'Pending' }]);
    await new SemaphoreSmsProvider('sem_key', 'MYAPP', fetchFn).send(sms);
    const { url, init } = request(fetchFn);
    expect(url).toBe('https://api.semaphore.co/api/v4/messages');
    const form = init.body as URLSearchParams;
    expect(form.get('apikey')).toBe('sem_key');
    expect(form.get('number')).toBe('639171234567');
    expect(form.get('message')).toBe('code 123456');
    expect(form.get('sendername')).toBe('MYAPP');
  });

  it('omits the sender name when none is configured', async () => {
    const fetchFn = reply(200, [{ status: 'Queued' }]);
    await new SemaphoreSmsProvider('k', undefined, fetchFn).send(sms);
    expect((request(fetchFn).init.body as URLSearchParams).has('sendername')).toBe(false);
  });

  it('fails permanently when the API answers 200 without accepting the message', async () => {
    const error = await failure(new SemaphoreSmsProvider('k', undefined, reply(200, [{ status: 'Failed' }])).send(sms));
    expect(error.retryable).toBe(false);
    expect((await failure(new SemaphoreSmsProvider('k', undefined, reply(200, [])).send(sms))).retryable).toBe(false);
  });

  it('retries on 5xx', async () => {
    expect((await failure(new SemaphoreSmsProvider('k', undefined, reply(503, 'down')).send(sms))).retryable).toBe(true);
  });
});

describe('TwilioSmsProvider', () => {
  const sid = 'AC' + 'a'.repeat(32);

  it('uses basic auth and the From number', async () => {
    const fetchFn = reply(201, { sid: 'SM1' });
    await new TwilioSmsProvider(sid, 'token', '+15005550006', fetchFn).send(sms);
    const { url, init, headers } = request(fetchFn);
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`);
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${sid}:token`).toString('base64')}`);
    const form = init.body as URLSearchParams;
    expect(form.get('To')).toBe('+639171234567');
    expect(form.get('Body')).toBe('code 123456');
    expect(form.get('From')).toBe('+15005550006');
    expect(form.has('MessagingServiceSid')).toBe(false);
  });

  it('uses MessagingServiceSid when the sender is a messaging service', async () => {
    const fetchFn = reply(201, {});
    await new TwilioSmsProvider(sid, 'token', 'MG' + 'b'.repeat(32), fetchFn).send(sms);
    const form = request(fetchFn).init.body as URLSearchParams;
    expect(form.get('MessagingServiceSid')).toBe('MG' + 'b'.repeat(32));
    expect(form.has('From')).toBe(false);
  });

  it('classifies failures', async () => {
    expect((await failure(new TwilioSmsProvider(sid, 't', '+1500', reply(429, { code: 20429 })).send(sms))).retryable).toBe(true);
    expect((await failure(new TwilioSmsProvider(sid, 't', '+1500', reply(400, { code: 21211 })).send(sms))).retryable).toBe(false);
  });
});

describe('outbox providers', () => {
  it('accept everything and send nothing', async () => {
    await expect(new OutboxEmailProvider().send()).resolves.toBeUndefined();
    await expect(new OutboxSmsProvider().send()).resolves.toBeUndefined();
  });
});
