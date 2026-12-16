import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ErrorResponse } from '../http/error-response.js';
import { encryptCompact, importPublicJwk, type P256PublicJwk } from './jwe.js';

export type ResponseEncryptionMode = 'off' | 'optional' | 'required';

export const RESPONSE_KEY_HEADER = 'X-Response-Key';
export const JOSE_CONTENT_TYPE = 'application/jose; charset=utf-8';

const MAX_HEADER_LENGTH = 1024;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const EXEMPT_PATHS = [/^\/api\/health(\/|$)/i, /^\/api\/metrics\/?$/i, /^\/docs(\/|-|$)/i];

function parseResponseKey(header: string): P256PublicJwk {
  if (header.length > MAX_HEADER_LENGTH || !BASE64URL.test(header)) throw new Error('malformed header');
  return importPublicJwk(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')), { requireKid: true }).jwk;
}

function reject(res: Response, status: number, errorCode: string, message: string): void {
  const requestId = res.getHeader('X-Request-Id');
  const body: ErrorResponse = {
    statusCode: status,
    error: 'Bad Request',
    message,
    errorCode,
    ...(typeof requestId === 'string' ? { requestId } : {}),
    timestamp: new Date().toISOString(),
  };
  res.status(status).json(body);
}

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const STRIPPED_HEADERS = ['ETag', 'Last-Modified', 'Content-Range', 'Accept-Ranges', 'Content-Disposition', 'Content-Encoding'];

type WriteCallback = (error?: Error | null) => void;

function endArguments(chunk: unknown, encoding: unknown, callback: unknown): { chunk: unknown; encoding?: BufferEncoding; done?: WriteCallback } {
  if (typeof chunk === 'function') return { chunk: undefined, done: chunk as WriteCallback };
  if (typeof encoding === 'function') return { chunk, done: encoding as WriteCallback };
  return {
    chunk,
    ...(typeof encoding === 'string' ? { encoding: encoding as BufferEncoding } : {}),
    ...(typeof callback === 'function' ? { done: callback as WriteCallback } : {}),
  };
}

function mediaType(res: Response): string {
  const value = res.getHeader('Content-Type');
  const type = (typeof value === 'string' ? value : '').split(';')[0]!.trim().toLowerCase();
  return type === 'application/json' ? 'json' : type || 'application/octet-stream';
}

/**
 * Buffers everything written to the response (res.send, res.json, res.write/end, streams, sendFile) and sends it as one JWE.
 * Nothing leaves in clear once a key is accepted: bodies over the cap or encryption failures become a bodiless 500.
 */
function encryptResponse(req: Request, res: Response, key: P256PublicJwk): void {
  const end = res.end.bind(res) as (chunk?: unknown, done?: WriteCallback) => Response;
  const chunks: Buffer[] = [];
  let size = 0;
  let overflow = false;

  const collect = (chunk: unknown, encoding?: BufferEncoding): void => {
    if (chunk === undefined || chunk === null || chunk === '') return;
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, encoding ?? 'utf8') : Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) {
      overflow = true;
      chunks.length = 0;
    } else if (!overflow) {
      chunks.push(bytes);
    }
  };

  res.flushHeaders = (): void => undefined;
  res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown): boolean => {
    const { encoding: enc, done } = endArguments(chunk, encoding, callback);
    collect(chunk, enc);
    done?.();
    return true;
  }) as Response['write'];
  res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown): Response => {
    const { chunk: last, encoding: enc, done } = endArguments(chunk, encoding, callback);
    collect(last, enc);
    if (res.headersSent) {
      res.destroy();
      return res;
    }
    if (!overflow && (size === 0 || req.method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304)) {
      if (size === 0 && req.method === 'HEAD') res.removeHeader('Content-Length');
      return end(undefined, done);
    }
    let payload: string;
    try {
      if (overflow) throw new Error('response too large');
      const rid = res.getHeader('X-Request-Id');
      payload = encryptCompact(Buffer.concat(chunks), key, {
        cty: mediaType(res),
        ...(typeof rid === 'string' ? { rid } : {}),
        iat: Math.floor(Date.now() / 1000),
      });
      res.setHeader('Content-Type', JOSE_CONTENT_TYPE);
    } catch {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      payload = JSON.stringify({ statusCode: 500, error: 'Internal Server Error', message: 'Internal server error' });
    }
    for (const name of STRIPPED_HEADERS) res.removeHeader(name);
    res.setHeader('Content-Length', Buffer.byteLength(payload));
    return end(payload, done);
  }) as Response['end'];
}

/**
 * Encrypts response bodies to the client key in `X-Response-Key` (see docs/response-encryption.md).
 * Wraps `res.write` and `res.end`, the one path every body takes, so controller results, error bodies, streams and files are all covered.
 * In required mode every non-exempt request needs a key: Express routes case-insensitively and decodes the path, so a prefix check could be bypassed.
 */
/** `bypass`: in `required` mode, lets a request without the header get a plain response when it resolves true (SSO_DIRECT_API_ACCESS). */
export function responseEncryptionMiddleware(mode: ResponseEncryptionMode, bypass?: (req: Request) => Promise<boolean>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (mode === 'off' || req.method === 'OPTIONS' || EXEMPT_PATHS.some((pattern) => pattern.test(req.path))) return next();

    res.vary(RESPONSE_KEY_HEADER);
    const header = req.headers['x-response-key'];
    if (header === undefined) {
      if (mode === 'required') {
        const refuse = () => reject(res, 400, 'response_key_required', `The ${RESPONSE_KEY_HEADER} header is required`);
        if (!bypass) return refuse();
        bypass(req).then((allowed) => (allowed ? next() : refuse()), refuse);
        return;
      }
      return next();
    }

    let key: P256PublicJwk;
    try {
      key = parseResponseKey(String(header));
    } catch {
      return reject(res, 400, 'invalid_response_key', `The ${RESPONSE_KEY_HEADER} header is not a valid P-256 public key`);
    }
    encryptResponse(req, res, key);
    next();
  };
}
