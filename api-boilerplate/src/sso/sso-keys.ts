import { Injectable } from '@nestjs/common';
import { JwtSigner, JwtVerifier, type Duration, type JwtClaims } from '@nestjs/authentication';
import { env } from '../config/env.js';
import type { SsoSigningKey } from '../config/sso-env.js';

export interface PublicJwk {
  kty: string;
  crv: string;
  x: string;
  y: string;
  kid: string;
  use: 'sig';
  alg: 'ES256';
}

/** The ES256 keys that sign ID tokens: the first signs, all are published so a rotation does not break verifiers. */
@Injectable()
export class SsoKeys {
  private signer: { kid: string; signer: JwtSigner } | undefined;

  /** Read when used, like the other identity settings, so the values the app was started with apply. */
  private get keys(): SsoSigningKey[] {
    return env().SSO_SIGNING_KEYS;
  }

  private get issuer(): string | undefined {
    return env().SSO_ISSUER;
  }

  private get idTokenTtl(): string {
    return env().SSO_ID_TOKEN_TTL;
  }

  /** Single sign-on works only with an issuer and a signing key. */
  get configured(): boolean {
    return this.keys.length > 0 && !!this.issuer;
  }

  get issuerUrl(): string {
    if (!this.issuer) throw new Error('SSO_ISSUER is not set');
    return this.issuer;
  }

  get idTokenTtlSeconds(): number {
    const match = /^(\d+)(s|m|h)$/.exec(this.idTokenTtl)!;
    return Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2] as 's' | 'm' | 'h'];
  }

  jwks(): { keys: PublicJwk[] } {
    return {
      keys: this.keys.map(({ kid, publicKey }) => {
        const jwk = publicKey.export({ format: 'jwk' });
        return { kty: jwk.kty!, crv: jwk.crv!, x: jwk.x!, y: jwk.y!, kid, use: 'sig' as const, alg: 'ES256' as const };
      }),
    };
  }

  /**
   * An `id_token_hint` sent to the logout endpoint: one of our ID tokens, checked by signature and issuer. It may have
   * expired (OIDC RP-Initiated Logout §2), so it is accepted for up to a day past its expiry.
   */
  async verifyIdTokenHint(token: string): Promise<JwtClaims | null> {
    let kid: unknown;
    try {
      kid = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')).kid;
    } catch {
      return null;
    }
    const key = this.keys.find((k) => k.kid === kid);
    if (!key) return null;
    try {
      return await new JwtVerifier({ key: key.publicKey, algorithms: ['ES256'], issuer: this.issuerUrl, audience: false, clockTolerance: '1d' }).verify(token);
    } catch {
      return null;
    }
  }

  signIdToken(clientId: string, claims: JwtClaims): string {
    const [current] = this.keys;
    if (!current) throw new Error('SSO_SIGNING_KEYS is not set');
    if (this.signer?.kid !== current.kid) {
      this.signer = {
        kid: current.kid,
        signer: new JwtSigner({ key: current.privateKey, alg: 'ES256', kid: current.kid, issuer: this.issuerUrl, ttl: this.idTokenTtl as Duration, type: 'JWT' }),
      };
    }
    return this.signer.signer.sign({ ...claims, aud: clientId });
  }
}
