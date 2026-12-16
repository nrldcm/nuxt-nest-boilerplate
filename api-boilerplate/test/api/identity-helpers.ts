import { DataSource } from 'typeorm';
import { NotificationOutboxEntity } from '../../dist/notifications/entities/notification-outbox.entity.js';
import { bearer, type TestApp } from '../app.js';
import { TotpGenerator, waitFor } from './helpers.js';

export interface OutboxMail {
  recipient: string;
  template: string;
  channel: string;
  payload: Record<string, any> | null;
  createdAt: Date;
}

export async function mailsTo(t: TestApp, recipient: string, template: string, since = new Date(0)): Promise<OutboxMail[]> {
  const rows = await t.app.get(DataSource).getRepository(NotificationOutboxEntity).find({ where: { recipient, template } });
  return rows
    .filter((row) => row.createdAt >= since)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()) as unknown as OutboxMail[];
}

/** The newest message to `recipient` with `template`, once the (background) send has been written. */
export async function waitForMail(t: TestApp, recipient: string, template: string, since = new Date(0)): Promise<OutboxMail> {
  return waitFor(async () => (await mailsTo(t, recipient, template, since)).at(-1));
}

export const tokenFromLink = (mail: OutboxMail): string => {
  const link = String(mail.payload?.link ?? '');
  const match = /token=([A-Za-z0-9_-]+)/.exec(link);
  if (!match) throw new Error(`no token in link ${link}`);
  return match[1]!;
};

/** Step-up for the `sensitive` context with a one-time code (a backup code, or an SMS or email code read from the outbox). */
export async function stepUpWithCode(t: TestApp, accessToken: string, method: string, code: string, context = 'sensitive'): Promise<Record<string, string>> {
  const start = await t.http().post('/api/v1/auth/step-up/start').set(bearer(accessToken)).send({ context }).expect(200);
  const verified = await t
    .http()
    .post('/api/v1/auth/step-up/verify')
    .set(bearer(accessToken))
    .send({ mfaToken: start.body.mfaToken, method, code })
    .expect(200);
  return { 'X-Step-Up': verified.body.stepUpToken as string };
}

/** The check a person without any other method passes: a code to their verified email. No headers when nothing is asked. */
export async function emailStepUp(t: TestApp, accessToken: string): Promise<Record<string, string>> {
  const start = await t.http().post('/api/v1/auth/step-up/start').set(bearer(accessToken)).send({ context: 'sensitive' }).expect(200);
  if (start.body.stepUpToken === null) return {};
  const { mfaToken } = start.body as { mfaToken: string };
  const me = await t.http().get('/api/v1/auth/me').set(bearer(accessToken)).expect(200);
  const since = new Date();
  await t.http().post('/api/v1/auth/step-up/challenge').set(bearer(accessToken)).send({ mfaToken, method: 'email' }).expect(200);
  const code = String((await waitForMail(t, me.body.email as string, 'otp', since)).payload!.code);
  const verified = await t.http().post('/api/v1/auth/step-up/verify').set(bearer(accessToken)).send({ mfaToken, method: 'email', code }).expect(200);
  return { 'X-Step-Up': verified.body.stepUpToken as string };
}

/** Runs the step-up flow for the `sensitive` context and returns the headers to send with the protected request. */
export async function stepUpHeaders(t: TestApp, accessToken: string, totp?: TotpGenerator): Promise<Record<string, string>> {
  const start = await t.http().post('/api/v1/auth/step-up/start').set(bearer(accessToken)).send({ context: 'sensitive' }).expect(200);
  if (start.body.stepUpToken === null) return {};
  if (!totp) throw new Error(`step-up needs a second factor: ${JSON.stringify(start.body)}`);
  const verified = await t
    .http()
    .post('/api/v1/auth/step-up/verify')
    .set(bearer(accessToken))
    .send({ mfaToken: start.body.mfaToken, method: 'totp', code: totp.next() })
    .expect(200);
  return { 'X-Step-Up': verified.body.stepUpToken as string };
}
