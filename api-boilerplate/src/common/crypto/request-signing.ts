import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ErrorResponse } from '../http/error-response.js';
import { currentRequest } from '../request-context.js';

export type RequestSigningMode = 'off' | 'required';

export const SIGNATURE_KEY_ID_HEADER = 'X-Signature-Key-Id';
export const SIGNATURE_TIMESTAMP_HEADER = 'X-Signature-Timestamp';
export const SIGNATURE_NONCE_HEADER = 'X-Signature-Nonce';
export const SIGNATURE_HEADER = 'X-Signature';
export const SIGNATURE_HEADERS = [SIGNATURE_KEY_ID_HEADER, SIGNATURE_TIMESTAMP_HEADER, SIGNATURE_NONCE_HEADER, SIGNATURE_HEADER] as const;

export const SIGNATURE_VERSION = 'v1';
export const MAX_CLOCK_SKEW_SECONDS = 30;
export const NONCE_TTL_MS = 60_000;
export const NONCE_CACHE_MAX_ENTRIES = 100_000;
export const MIN_SECRET_BYTES = 32;

const KID = /^[A-Za-z0-9_-]{1,32}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const TIMESTAMP = /^\d{1,12}$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const EXEMPT_PATHS = [/^\/api\/health(\/|$)/i, /^\/api\/metrics\/?$/i, /^\/docs(\/|-|$)/i];
const FAILURE_MESSAGE = 'Invalid request signature';

export interface SigningKey {
  kid: string;
  secret: Buffer;
}

/** Parses `kid:secret,kid2:secret2`; throws on the first malformed pair. */
export function parseSigningKeys(raw: string): SigningKey[] {
  const keys: SigningKey[] = [];
  for (const entry of raw.split(',').map((part) => part.trim()).filter(Boolean)) {
    const separator = entry.indexOf(':');
    const kid = separator < 0 ? entry : entry.slice(0, separator);
    const secret = separator < 0 ? '' : entry.slice(separator + 1);
    if (!KID.test(kid)) throw new Error(`key id "${kid.slice(0, 40)}" must be 1-32 characters of [A-Za-z0-9_-]`);
    if (keys.some((key) => key.kid === kid)) throw new Error(`key id "${kid}" is listed twice`);
    if (!BASE64URL.test(secret)) throw new Error(`secret of key "${kid}" must be base64url`);
    const bytes = Buffer.from(secret, 'base64url');
    if (bytes.length < MIN_SECRET_BYTES) throw new Error(`secret of key "${kid}" must decode to at least ${MIN_SECRET_BYTES} bytes`);
    keys.push({ kid, secret: bytes });
  }
  return keys;
}

export interface CanonicalInput {
  method: string;
  target: string;
  timestamp: string;
  nonce: string;
  requestId?: string | undefined;
  responseKey?: string | undefined;
  bodyHash: string;
}

export function sha256Hex(body: Uint8Array | string | undefined): string {
  return createHash('sha256').update(body ?? '').digest('hex');
}

export function canonicalString(input: CanonicalInput): string {
  return [
    SIGNATURE_VERSION,
    input.method.toUpperCase(),
    input.target,
    input.timestamp,
    input.nonce,
    input.requestId ?? '',
    input.responseKey ?? '',
    input.bodyHash,
  ].join('\n');
}

function hmac(secret: Buffer, canonical: string): Buffer {
  return createHmac('sha256', secret).update(canonical, 'utf8').digest();
}

export interface SignRequestInput {
  method: string;
  /** Path plus query string, exactly as sent. */
  target: string;
  /** The exact bytes that go on the wire. */
  body?: Uint8Array | string | undefined;
  requestId?: string | undefined;
  responseKey?: string | undefined;
  kid: string;
  /** base64url secret. */
  secret: string;
  /** Milliseconds since the epoch; defaults to Date.now(). */
  now?: number;
  /** base64url of 16 random bytes; defaults to a fresh one. */
  nonce?: string;
}

/** Reference client: returns the four signature headers and the canonical string that was signed. */
export function signRequest(input: SignRequestInput): { headers: Record<string, string>; canonical: string } {
  const timestamp = String(Math.floor((input.now ?? Date.now()) / 1000));
  const nonce = input.nonce ?? randomBytes(16).toString('base64url');
  const canonical = canonicalString({
    method: input.method,
    target: input.target,
    timestamp,
    nonce,
    requestId: input.requestId,
    responseKey: input.responseKey,
    bodyHash: sha256Hex(input.body),
  });
  const signature = hmac(Buffer.from(input.secret, 'base64url'), canonical).toString('base64url');
  return {
    canonical,
    headers: {
      [SIGNATURE_KEY_ID_HEADER]: input.kid,
      [SIGNATURE_TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_NONCE_HEADER]: nonce,
      [SIGNATURE_HEADER]: signature,
    },
  };
}

/** Remembers nonces for a fixed TTL. Map insertion order is expiry order, so every operation is amortized O(1). */
export class NonceCache {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = NONCE_TTL_MS,
    private readonly maxEntries = NONCE_CACHE_MAX_ENTRIES,
  ) {}

  get size(): number {
    return this.seen.size;
  }

  has(nonce: string, now: number): boolean {
    const expiresAt = this.seen.get(nonce);
    return expiresAt !== undefined && expiresAt > now;
  }

  add(nonce: string, now: number): void {
    this.seen.delete(nonce);
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt > now && this.seen.size < this.maxEntries) break;
      this.seen.delete(key);
    }
    this.seen.set(nonce, now + this.ttlMs);
  }
}

export type SignatureFailure = 'malformed' | 'unknown_key' | 'timestamp' | 'replay' | 'mismatch';

export interface VerifyInput {
  method: string;
  target: string;
  rawBody: Uint8Array | undefined;
  requestId: string | undefined;
  responseKey: string | undefined;
  keyId: string | undefined;
  timestamp: string | undefined;
  nonce: string | undefined;
  signature: string | undefined;
}

/** Returns null when the signature is valid (and records its nonce), otherwise the reason. Callers must answer every reason the same way. */
export function verifySignature(
  input: VerifyInput,
  keys: ReadonlyMap<string, Buffer>,
  nonces: NonceCache,
  nowMs: number,
): SignatureFailure | null {
  const { keyId, timestamp, nonce, signature } = input;
  if (keyId === undefined || timestamp === undefined || nonce === undefined || signature === undefined) return 'malformed';
  if (!KID.test(keyId) || !TIMESTAMP.test(timestamp) || !NONCE.test(nonce) || !SIGNATURE.test(signature)) return 'malformed';
  const provided = Buffer.from(signature, 'base64url');
  if (provided.toString('base64url') !== signature) return 'malformed';
  const secret = keys.get(keyId);
  if (!secret) return 'unknown_key';
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > MAX_CLOCK_SKEW_SECONDS) return 'timestamp';
  if (nonces.has(nonce, nowMs)) return 'replay';

  const expected = hmac(
    secret,
    canonicalString({
      method: input.method,
      target: input.target,
      timestamp,
      nonce,
      requestId: input.requestId,
      responseKey: input.responseKey,
      bodyHash: sha256Hex(input.rawBody),
    }),
  );
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return 'mismatch';
  nonces.add(nonce, nowMs);
  return null;
}

const rawBodies = new WeakMap<IncomingMessage, Buffer>();

/** `verify` hook for the JSON body parser: keeps the exact bytes that get hashed. */
export function captureRawBody(req: IncomingMessage, _res: unknown, buffer: Buffer): void {
  rawBodies.set(req, buffer);
}

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function reject(res: Response): void {
  const requestId = res.getHeader('X-Request-Id');
  const body: ErrorResponse = {
    statusCode: 401,
    error: 'Unauthorized',
    message: FAILURE_MESSAGE,
    errorCode: 'invalid_signature',
    ...(typeof requestId === 'string' ? { requestId } : {}),
    timestamp: new Date().toISOString(),
  };
  res.status(401).json(body);
}

export interface RequestSigningOptions {
  mode: RequestSigningMode;
  keys: readonly SigningKey[];
  now?: () => number;
  nonces?: NonceCache;
  /** Lets an unsigned request through when it resolves true (SSO_DIRECT_API_ACCESS). Never marks it as signed. */
  bypass?: ((req: Request) => Promise<boolean>) | undefined;
}

/**
 * Verifies the HMAC signature (see docs/request-signing.md). Mount it after the JSON body parser that uses `captureRawBody`,
 * and after the response-encryption middleware so the 401 is encrypted too.
 */
export function requestSigningMiddleware(options: RequestSigningOptions): RequestHandler {
  if (options.mode === 'off') return (_req, _res, next) => next();
  const keys = new Map(options.keys.map((key) => [key.kid, key.secret]));
  const nonces = options.nonces ?? new NonceCache();
  const now = options.now ?? Date.now;
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'OPTIONS' || EXEMPT_PATHS.some((pattern) => pattern.test(req.path))) return next();
    const failure = verifySignature(
      {
        method: req.method,
        target: req.originalUrl,
        rawBody: rawBodies.get(req),
        requestId: header(req, 'x-request-id'),
        responseKey: header(req, 'x-response-key'),
        keyId: header(req, 'x-signature-key-id'),
        timestamp: header(req, 'x-signature-timestamp'),
        nonce: header(req, 'x-signature-nonce'),
        signature: header(req, 'x-signature'),
      },
      keys,
      nonces,
      now(),
    );
    if (failure) {
      const unsigned = !header(req, 'x-signature') && !header(req, 'x-signature-key-id');
      if (unsigned && options.bypass) {
        options.bypass(req).then((allowed) => (allowed ? next() : reject(res)), () => reject(res));
        return;
      }
      return reject(res);
    }
    const context = currentRequest();
    if (context) context.signed = true;
    next();
  };
}
