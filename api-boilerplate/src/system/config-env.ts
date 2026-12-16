import { z } from 'zod';
import { envSchema } from '../config/env.js';
import { WEB_KEY_SCHEMAS, isSecretKey, type ConfigKeyDefinition } from './config-registry.js';
import type { ConfigTarget } from './entities/config-version.entity.js';

export interface Violation {
  key: string;
  message: string;
}

const MAX_VALUE_LENGTH = 4096;
const hasControlCharacter = (value: string): boolean => [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
const GENERIC_SECRET_MESSAGE = 'does not meet the requirements for this secret';
/** Messages written in our own schemas that cannot contain a value; every other message about a secret is replaced. */
const STATIC_SECRET_MESSAGE = /^(must be at least \d+ (characters|bytes)\b[^"']*|required when [A-Z_=a-z ]+|replace the placeholder with a random secret[^"']*)$/;

let realEnvironment: Record<string, string | undefined> | undefined;

/** The environment as the deployment provided it, captured before any stored override is applied. */
export function captureRealEnv(source: NodeJS.ProcessEnv = process.env): void {
  realEnvironment ??= { ...source };
}

/** Module load comes first: ConfigModule later writes the defaults it validated back into process.env. */
captureRealEnv();

export function realEnv(): Record<string, string | undefined> {
  captureRealEnv();
  return realEnvironment!;
}

export function resetRealEnvForTests(): void {
  realEnvironment = undefined;
}

/** Turns a request value into the one canonical string that is stored, or reports why it cannot be used. */
export function normalizeValue(definition: ConfigKeyDefinition, raw: unknown): { value: string } | { message: string } {
  if (typeof raw !== 'string') return { message: 'must be a string' };
  if (raw.length > MAX_VALUE_LENGTH) return { message: 'is too long' };
  if (hasControlCharacter(raw)) return { message: 'must not contain control characters' };
  const secret = isSecretKey(definition);
  const value = secret ? raw : raw.trim();
  switch (definition.type) {
    case 'int':
      return /^-?\d{1,15}$/.test(value) ? { value: String(Number(value)) } : { message: 'must be a whole number' };
    case 'bool': {
      const parsed = z.stringbool().safeParse(value);
      return parsed.success ? { value: String(parsed.data) } : { message: 'must be true or false' };
    }
    case 'enum':
      return definition.values?.includes(value) ? { value } : { message: `must be one of ${definition.values?.join(', ')}` };
    case 'url': {
      const parsed = z.url({ protocol: /^https?$/ }).safeParse(value);
      return parsed.success ? { value } : { message: 'must be an http(s) URL' };
    }
    case 'list':
      return { value: value.split(',').map((part) => part.trim()).filter(Boolean).join(',') };
    default:
      return value.length > 0 ? { value } : { message: 'must not be empty; remove the override to fall back to the environment' };
  }
}

export function candidateEnv(overrides: ReadonlyMap<string, string>): NodeJS.ProcessEnv {
  return { ...realEnv(), ...Object.fromEntries(overrides) };
}

function scrub(message: string, secrets: readonly string[]): string {
  return secrets.reduce((text, secret) => (secret.length >= 4 ? text.split(secret).join('[redacted]') : text), message);
}

/** The whole environment must still parse, with the production rules. Messages never carry a secret value. */
export function validateApiEnvironment(candidate: NodeJS.ProcessEnv, secretKeys: ReadonlySet<string>): Violation[] {
  const result = envSchema.safeParse(candidate);
  if (result.success) return [];
  const secrets = [...secretKeys].map((key) => candidate[key]).filter((value): value is string => !!value);
  const seen = new Set<string>();
  const violations: Violation[] = [];
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? '');
    const message = secretKeys.has(key) ? (STATIC_SECRET_MESSAGE.test(issue.message) ? scrub(issue.message, secrets) : GENERIC_SECRET_MESSAGE) : scrub(issue.message, secrets);
    if (seen.has(`${key}:${message}`)) continue;
    seen.add(`${key}:${message}`);
    violations.push({ key, message });
  }
  return violations;
}

export function validateWebValue(key: string, value: string): Violation | null {
  const schema = WEB_KEY_SCHEMAS[key];
  if (!schema) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? null : { key, message: key === 'turnstileSecretKey' ? GENERIC_SECRET_MESSAGE : (parsed.error.issues[0]?.message ?? 'is invalid') };
}

export function validateOverrides(service: ConfigTarget, overrides: ReadonlyMap<string, string>, secretKeys: ReadonlySet<string>): Violation[] {
  if (service === 'api') return validateApiEnvironment(candidateEnv(overrides), secretKeys);
  return [...overrides].flatMap(([key, value]) => validateWebValue(key, value) ?? []);
}

/** The string shown for a parsed environment value. */
export function displayValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'object' && item !== null && 'host' in item ? `${String(item.host)}:${String(item.port)}` : String(item))).join(',');
  if (typeof value === 'object') return null;
  return String(value);
}
