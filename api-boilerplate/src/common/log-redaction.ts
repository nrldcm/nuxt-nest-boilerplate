/**
 * Removes secrets from what is about to be written to a log file: values under sensitive key names, bearer
 * tokens, JWTs, one-time codes, passwords in URLs and the values of secret environment variables.
 * Everything here is pure: the same input always gives the same output, and nothing throws.
 */
export const REDACTED = '[REDACTED]';

const MAX_TEXT = 4_000;
const MAX_STACK = 8_000;
const MAX_ITEMS = 100;
const MAX_DEPTH = 5;

/** Key names are compared in lower case without separators: `x-api-key`, `apiKey` and `API_KEY` are one name. */
const SENSITIVE_KEY =
  /passw(or)?d|passwd|passphrase|passcode|secret|token|authorization|cookie|apikey|accesskey|credential|signature|privatekey|masterkey|encryptionkey|pepper|csrf|xsrf|sessionid|otp|totp|verificationcode|securitycode|smscode|mfacode|recoverycode|backupcode|stepup|deviceid|clientsecret|jwt/;
const EXACT_SENSITIVE_KEY = /^(code|pin|pwd|pass|key|auth|cookies|bearer)$/;
/** Whole bodies are never logged, whatever they hold. */
const BODY_KEY = /^(body|rawbody|requestbody|responsebody|reqbody|resbody|payload|headers|requestheaders|responseheaders|formdata)$/;

const ENV_SECRET_NAME = /pass|secret|token|key|pepper|credential|private|signature/i;
const MIN_SECRET_LENGTH = 8;

export function isSensitiveKey(key: string): boolean {
  const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_KEY.test(name) || EXACT_SENSITIVE_KEY.test(name) || BODY_KEY.test(name);
}

const HEADER_LINE = /\b(proxy-authorization|authorization|set-cookie|cookie)(["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*)/gi;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const BASIC = /\b(Basic)\s+[A-Za-z0-9+/]{16,}={0,2}/gi;
const JWT = /\beyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g;
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/)([^\s/:@]+):([^\s/@]+)@/gi;
const NAMED_VALUE =
  /\b(password|passwd|pwd|passphrase|secret|client_secret|token|access_token|refresh_token|id_token|api[_-]?key|apikey|signature|session(?:_?id)?)(["']?\s*[:=]\s*["']?)([^\s"',;&]+)/gi;
const ONE_TIME_CODE = /\b(code|otp|pin|passcode)\b(["']?\s*(?:is|was|:|=)?\s*["']?)(\d{4,10})\b/gi;

export interface RedactorOptions {
  /** Literal secret values to remove wherever they appear. Defaults to the secrets found in `process.env`. */
  secrets?: readonly string[];
}

export interface Redactor {
  /** Cleans one piece of text. */
  text(input: string, max?: number): string;
  /** Cleans anything that can be turned into JSON, without changing the original. */
  value(input: unknown): unknown;
}

/** The values of environment variables that look like secrets, longest first. */
export function secretsFromEnvironment(source: NodeJS.ProcessEnv = process.env): string[] {
  const found = new Set<string>();
  for (const [name, value] of Object.entries(source)) {
    if (!value || !ENV_SECRET_NAME.test(name)) continue;
    if (value.length >= MIN_SECRET_LENGTH) found.add(value);
    for (const part of value.split(/[,:;]/)) {
      if (part.length >= 12) found.add(part.trim());
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}

export function createRedactor(options: RedactorOptions = {}): Redactor {
  const secrets = (options.secrets ?? secretsFromEnvironment()).filter((secret) => secret.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);

  function text(input: string, max = MAX_TEXT): string {
    let out = input;
    for (const secret of secrets) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    out = out
      .replace(HEADER_LINE, `$1$2${REDACTED}`)
      .replace(BEARER, `$1 ${REDACTED}`)
      .replace(BASIC, `$1 ${REDACTED}`)
      .replace(JWT, REDACTED)
      .replace(URL_PASSWORD, `$1$2:${REDACTED}@`)
      .replace(NAMED_VALUE, `$1$2${REDACTED}`)
      .replace(ONE_TIME_CODE, `$1$2${REDACTED}`);
    return out.length > max ? `${out.slice(0, max)}...[${out.length - max} more characters]` : out;
  }

  function walk(input: unknown, depth: number, seen: WeakSet<object>): unknown {
    switch (typeof input) {
      case 'string':
        return text(input);
      case 'number':
      case 'boolean':
      case 'undefined':
        return input;
      case 'bigint':
        return input.toString();
      case 'function':
      case 'symbol':
        return undefined;
    }
    if (input === null || input === undefined) return input;
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
    if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer) return `[binary ${input.byteLength} bytes]`;
    if (seen.has(input)) return '[Circular]';
    if (depth >= MAX_DEPTH) return '[Object]';
    seen.add(input);
    if (input instanceof Error) {
      const error: Record<string, unknown> = { name: input.name, message: text(input.message) };
      if (input.stack) error.stack = text(input.stack, MAX_STACK);
      const code = (input as { code?: unknown }).code;
      if (typeof code === 'string' || typeof code === 'number') error.code = code;
      if (input.cause !== undefined) error.cause = walk(input.cause, depth + 1, seen);
      return error;
    }
    if (Array.isArray(input)) return input.slice(0, MAX_ITEMS).map((item) => walk(item, depth + 1, seen));
    if (input instanceof Map || input instanceof Set) return `[${input.constructor.name} of ${input.size}]`;
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const key of Object.keys(input)) {
      if (count++ >= MAX_ITEMS) break;
      let item: unknown;
      try {
        item = (input as Record<string, unknown>)[key];
      } catch {
        item = '[unreadable]';
      }
      out[key] = isSensitiveKey(key) ? REDACTED : walk(item, depth + 1, seen);
    }
    return out;
  }

  return {
    text,
    value(input) {
      try {
        return walk(input, 0, new WeakSet());
      } catch {
        return '[unserializable]';
      }
    },
  };
}
