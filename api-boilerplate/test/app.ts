import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../dist/app.module.js';
import { configureApp } from '../dist/app.setup.js';
import { env, type Env } from '../dist/config/env.js';

export const ADMIN = { email: 'admin@example.com', password: 'Super-Admin-Passw0rd!' };
export const STRONG_PASSWORD = 'Str0ng!Passw0rd-xyz';

export interface TestApp {
  app: NestExpressApplication;
  http: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

/** Boots the real application (all middleware, guards, pipes and filters) on the test database. */
export async function createTestApp(overrides: Partial<Env> = {}): Promise<TestApp> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: false });
  configureApp(app, { ...env(), ...overrides });
  await app.init();
  const server = app.getHttpServer() as App;
  return { app, http: () => request(server), close: () => app.close() };
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export async function login(t: TestApp, email: string, password: string, extra: Record<string, string> = {}): Promise<Tokens> {
  const res = await t.http().post('/api/v1/auth/login').send({ email, password, ...extra });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`login ${email} failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body as Tokens;
}

/** Id of a seeded role, looked up through the API. */
export async function roleId(t: TestApp, token: string, name: string): Promise<string> {
  const res = await t.http().get('/api/v1/roles').set(bearer(token));
  const roles = (Array.isArray(res.body) ? res.body : res.body.items) as { id: string; name: string }[];
  const role = roles.find((r) => r.name === name);
  if (!role) throw new Error(`role ${name} not found: ${res.status}`);
  return role.id;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}.${randomUUID().slice(0, 8)}@example.com`;
}

/** Creates a user through the API as the given actor and returns its id. */
export async function createUser(
  t: TestApp,
  actorToken: string,
  input: { email?: string; password?: string; firstName?: string; lastName?: string; department?: string | null; roleIds?: string[] } = {},
): Promise<{ id: string; email: string; password: string }> {
  const email = input.email ?? uniqueEmail();
  const password = input.password ?? STRONG_PASSWORD;
  const res = await t
    .http()
    .post('/api/v1/users')
    .set(bearer(actorToken))
    .send({
      email,
      password,
      firstName: input.firstName ?? 'Test',
      lastName: input.lastName ?? 'User',
      ...(input.department !== undefined ? { department: input.department } : {}),
      ...(input.roleIds ? { roleIds: input.roleIds } : {}),
    });
  if (res.status !== 201) throw new Error(`create user failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.id, email, password };
}
