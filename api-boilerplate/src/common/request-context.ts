import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Approximate location the edge (Cloudflare) put in request headers. Only trusted on signed requests. */
export interface GeoHints {
  country?: string;
  region?: string;
  city?: string;
}

export interface RequestContext {
  requestId: string;
  ip: string;
  userAgent: string | null;
  geo?: GeoHints;
  /** The request signature was verified: the caller is a trusted BFF. */
  signed?: boolean;
}

const storage = new AsyncLocalStorage<RequestContext>();
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function currentRequest(): RequestContext | undefined {
  return storage.getStore();
}

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

const COUNTRY = /^[A-Z]{2}$/;
const NOT_A_COUNTRY = new Set(['XX', 'T1']);

function place(value: string | undefined): string | undefined {
  const cleaned = value?.replace(/\p{Cc}/gu, '').trim().slice(0, 100);
  return cleaned || undefined;
}

export function readGeoHints(header: (name: string) => string | undefined): GeoHints | undefined {
  const country = header('cf-ipcountry')?.trim().toUpperCase();
  const region = place(header('cf-region'));
  const city = place(header('cf-ipcity'));
  const hints: GeoHints = {
    ...(country && COUNTRY.test(country) && !NOT_A_COUNTRY.has(country) ? { country } : {}),
    ...(region ? { region } : {}),
    ...(city ? { city } : {}),
  };
  return Object.keys(hints).length > 0 ? hints : undefined;
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', requestId);
  const userAgent = req.header('user-agent')?.slice(0, 255) ?? null;
  const geo = readGeoHints((name) => req.header(name));
  storage.run({ requestId, ip: req.ip ?? '0.0.0.0', userAgent, ...(geo ? { geo } : {}) }, next);
}
