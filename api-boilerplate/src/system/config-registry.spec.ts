import type { z } from 'zod';
import { envSchema } from '../config/env.js';
import { CONFIG_GROUPS, CONFIG_REGISTRY, CONFIG_TYPES, WEB_KEY_SCHEMAS, findKey, isSecretKey, registryFor } from './config-registry.js';

const envKeys = Object.keys((envSchema.in as unknown as z.ZodObject).shape);

describe('config registry', () => {
  it('classifies every environment key exactly once', () => {
    const registered = registryFor('api').map((definition) => definition.key);
    expect(new Set(registered).size).toBe(registered.length);
    expect(envKeys.filter((key) => !registered.includes(key))).toEqual([]);
    expect(registered.filter((key) => !envKeys.includes(key))).toEqual([]);
  });

  it('uses only known groups and types, and describes each key', () => {
    for (const definition of CONFIG_REGISTRY) {
      expect(CONFIG_GROUPS).toContain(definition.group);
      expect(CONFIG_TYPES).toContain(definition.type);
      expect(definition.description.length).toBeGreaterThan(5);
      if (definition.type === 'enum') expect(definition.values?.length).toBeGreaterThan(1);
    }
  });

  it('keeps the connection, key material and console switches read-only', () => {
    for (const key of ['NODE_ENV', 'HOST', 'PORT', 'DB_TYPE', 'DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME', 'CONFIG_MASTER_KEY', 'SYSTEM_CONSOLE_ENABLED', 'SYSTEM_CONSOLE_IP_ALLOWLIST', 'SYSTEM_CONFIG_APPROVALS', 'SYSTEM_CONFIG_SAFE_MODE', 'RESTART_SUPERVISED', 'JWT_ACCESS_SECRET', 'MFA_ENCRYPTION_KEY', 'SSO_SIGNING_KEYS', 'SSO_ISSUER', 'SSO_DIRECT_API_ACCESS', 'REQUEST_SIGNING', 'REQUEST_SIGNING_KEYS', 'RESPONSE_ENCRYPTION', 'NOTIFICATIONS_STORE_CONTENT', 'SEED_ADMIN_PASSWORD', 'SEED_DEV_PASSWORD', 'TRUST_PROXY']) {
      expect(findKey('api', key)?.bootstrap, key).toBe(true);
    }
  });

  it('treats every credential as a secret', () => {
    const credentials = ['OTP_PEPPER', 'METRICS_TOKEN', 'RESEND_API_KEY', 'SENDGRID_API_KEY', 'SEMAPHORE_API_KEY', 'TWILIO_AUTH_TOKEN', 'GOOGLE_CLIENT_SECRET', 'FACEBOOK_APP_SECRET', 'IPINFO_TOKEN', 'DB_PASSWORD', 'DB_REPLICA_PASSWORD', 'REDIS_URL', 'JWT_ACCESS_SECRET', 'MFA_ENCRYPTION_KEY', 'CONFIG_MASTER_KEY', 'SSO_SIGNING_KEYS', 'REQUEST_SIGNING_KEYS', 'SEED_ADMIN_PASSWORD', 'SEED_DEV_PASSWORD'];
    for (const key of credentials) expect(isSecretKey(findKey('api', key)!), key).toBe(true);
    const secrets = registryFor('api').filter(isSecretKey).map((definition) => definition.key);
    expect(secrets.sort()).toEqual([...credentials, ...secrets.filter((key) => !credentials.includes(key))].sort());
  });

  it('marks the keys the code re-reads at runtime as hot, and nothing else', () => {
    expect(registryFor('api').filter((definition) => definition.reload === 'hot').map((definition) => definition.key).sort()).toEqual(['SCHEDULE_DEFAULT_TIMEZONE', 'SCHEDULE_MISSED_GRACE_MINUTES']);
  });

  it('lets the production-only protections stay with the environment schema', () => {
    expect(findKey('api', 'OTP_LIMITS_ENABLED')?.bootstrap).toBe(false);
  });

  it('has a validator for every web key that is not a free string', () => {
    for (const definition of registryFor('web')) expect(WEB_KEY_SCHEMAS[definition.key], definition.key).toBeDefined();
    expect(findKey('web', 'LOGIN_MAX_ATTEMPTS')).toBeUndefined();
    expect(findKey('api', 'upstreamTimeoutMs')).toBeUndefined();
  });
});
