import { Logger } from '@nestjs/common';
import { isPublicIp } from '../../common/ip.js';
import type { GeoHints } from '../../common/request-context.js';
import type { GeoIpProviderName } from '../../config/identity-env.js';

export interface GeoLocation {
  /** ISO 3166-1 alpha-2 */
  country: string | null;
  region: string | null;
  city: string | null;
}

export interface GeoRequest {
  geo?: GeoHints | undefined;
  signed?: boolean | undefined;
}

/** Approximate location of an IP address. Implementations never throw: an unknown location is `null`. */
export abstract class GeoLocator {
  /** The lookup may take a while: callers store the session first and fill the location in afterwards. */
  abstract readonly deferred: boolean;
  abstract locate(ip: string, request?: GeoRequest): Promise<GeoLocation | null>;
}

export class NoGeoLocator extends GeoLocator {
  readonly deferred = false;

  async locate(): Promise<null> {
    return null;
  }
}

/** Reads the headers Cloudflare added at the edge, but only on requests the BFF signed. */
export class CloudflareGeoLocator extends GeoLocator {
  readonly deferred = false;

  async locate(_ip: string, request?: GeoRequest): Promise<GeoLocation | null> {
    const hints = request?.signed ? request.geo : undefined;
    if (!hints) return null;
    return { country: hints.country ?? null, region: hints.region ?? null, city: hints.city ?? null };
  }
}

const IPINFO_URL = 'https://ipinfo.io';
const IPINFO_TIMEOUT_MS = 3_000;
const HIT_TTL_MS = 24 * 3_600_000;
const MISS_TTL_MS = 5 * 60_000;
const MAX_CACHED_IPS = 10_000;
const WARN_EVERY_MS = 60_000;

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.replace(/\p{Cc}/gu, '').trim().slice(0, max) : null;

/** Looks public addresses up at ipinfo.io. Answers are cached for 24 h per IP, failures for 5 min. */
export class IpInfoGeoLocator extends GeoLocator {
  readonly deferred = true;
  private readonly logger = new Logger(IpInfoGeoLocator.name);
  private readonly cache = new Map<string, { value: GeoLocation | null; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<GeoLocation | null>>();
  private lastWarning = 0;

  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    super();
  }

  async locate(ip: string): Promise<GeoLocation | null> {
    if (!isPublicIp(ip)) return null;
    const cached = this.cache.get(ip);
    if (cached && cached.expiresAt > this.now()) return cached.value;
    const running = this.pending.get(ip);
    if (running) return running;
    const lookup = this.lookup(ip).finally(() => this.pending.delete(ip));
    this.pending.set(ip, lookup);
    return lookup;
  }

  private async lookup(ip: string): Promise<GeoLocation | null> {
    let value: GeoLocation | null = null;
    let ttl = HIT_TTL_MS;
    try {
      const response = await this.fetcher(`${IPINFO_URL}/${ip}/json`, {
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(IPINFO_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as Record<string, unknown>;
      const country = text(body.country, 40)?.toUpperCase() ?? null;
      value = { country: country && /^[A-Z]{2}$/.test(country) ? country : null, region: text(body.region, 100), city: text(body.city, 100) };
      if (!value.country && !value.region && !value.city) value = null;
    } catch (error) {
      ttl = MISS_TTL_MS;
      this.warn(error);
    }
    this.remember(ip, value, ttl);
    return value;
  }

  private remember(ip: string, value: GeoLocation | null, ttl: number): void {
    this.cache.delete(ip);
    if (this.cache.size >= MAX_CACHED_IPS) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(ip, { value, expiresAt: this.now() + ttl });
  }

  private warn(error: unknown): void {
    if (this.now() - this.lastWarning < WARN_EVERY_MS) return;
    this.lastWarning = this.now();
    this.logger.warn(`IP lookup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function createGeoLocator(provider: GeoIpProviderName, ipinfoToken: string | undefined): GeoLocator {
  if (provider === 'cloudflare') return new CloudflareGeoLocator();
  if (provider === 'ipinfo' && ipinfoToken) return new IpInfoGeoLocator(ipinfoToken);
  return new NoGeoLocator();
}
