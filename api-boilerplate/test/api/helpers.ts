import { createHmac } from 'node:crypto';
import { RequestAuditService } from '../../dist/audit/request-audit.service.js';
import {
  ADMIN,
  bearer,
  createUser,
  login,
  roleId,
  type TestApp,
  type Tokens,
} from '../app.js';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  token: string;
  tokens: Tokens;
}

export async function adminToken(t: TestApp): Promise<string> {
  return (await login(t, ADMIN.email, ADMIN.password)).accessToken;
}

export async function adminId(t: TestApp, token: string): Promise<string> {
  const me = await t
    .http()
    .get('/api/v1/auth/me')
    .set(bearer(token))
    .expect(200);
  return me.body.id as string;
}

/** Creates a user with one seeded or custom role (by name) and signs it in. */
export async function userWithRole(
  t: TestApp,
  creatorToken: string,
  role: string,
  options: {
    department?: string | null;
    firstName?: string;
    lastName?: string;
  } = {},
): Promise<TestUser> {
  const id = await roleId(t, creatorToken, role);
  const user = await createUser(t, creatorToken, { ...options, roleIds: [id] });
  const tokens = await login(t, user.email, user.password);
  return { ...user, token: tokens.accessToken, tokens };
}

/** Creates a custom role carrying the given grants (as super admin), a user holding it, and signs the user in. */
export async function userWithGrants(
  t: TestApp,
  superAdminToken: string,
  role: {
    level: number;
    grants: { permission: string; condition?: unknown; fields?: string[] }[];
  },
  options: { department?: string | null } = {},
): Promise<TestUser> {
  const created = await t
    .http()
    .post('/api/v1/roles')
    .set(bearer(superAdminToken))
    .send({ name: `custom-${randomSuffix()}`, ...role })
    .expect(201);
  const user = await createUser(t, superAdminToken, {
    ...options,
    roleIds: [created.body.id as string],
  });
  const tokens = await login(t, user.email, user.password);
  return { ...user, token: tokens.accessToken, tokens };
}

export function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error(`invalid base32 character ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret))
    .update(counter)
    .digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(binary).padStart(6, '0');
}

export const currentStep = () => Math.floor(Date.now() / 30_000);

/** Hands out codes for strictly increasing time steps inside the server's ±1 window (each step is accepted once). */
export class TotpGenerator {
  private last = -Infinity;
  constructor(readonly secret: string) {}

  next(): string {
    const now = currentStep();
    const step = Math.max(this.last + 1, now - 1);
    if (step > now + 1) throw new Error('out of TOTP steps in this window');
    this.last = step;
    return totp(this.secret, step);
  }

  /** A 6-digit code that matches no step in the window. */
  wrong(): string {
    const now = currentStep();
    const valid = new Set(
      [-2, -1, 0, 1, 2].map((d) => totp(this.secret, now + d)),
    );
    for (let n = 0; ; n++) {
      const code = String(n).padStart(6, '0');
      if (!valid.has(code)) return code;
    }
  }
}

export async function flushAuditLogs(t: TestApp): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await t.app.get(RequestAuditService).flush();
}

export async function waitFor<T>(
  probe: () => Promise<T | undefined>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
