import { GoogleJwksCache, IdTokenError, verifyGoogleIdToken } from './google-id-token.js';
import { appSecretProof } from './oauth-crypto.js';

export const OAUTH_PROVIDERS = ['google', 'facebook'] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export interface SocialProfile {
  subject: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
}

export interface AuthorizationRequest {
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string;
}

export interface ExchangeRequest {
  code: string;
  redirectUri: string;
  codeVerifier: string;
  nonce: string;
}

export class OAuthProviderError extends Error {}

export interface OAuthProviderClient {
  authorizationUrl(request: AuthorizationRequest): string;
  exchange(request: ExchangeRequest): Promise<SocialProfile>;
}

const TIMEOUT_MS = 8000;

async function postForm(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) throw new OAuthProviderError(`token endpoint answered ${response.status}`);
  return json;
}

export class GoogleClient implements OAuthProviderClient {
  constructor(
    private readonly credentials: ProviderCredentials,
    private readonly jwks = new GoogleJwksCache(),
  ) {}

  authorizationUrl(request: AuthorizationRequest): string {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.credentials.clientId,
      redirect_uri: request.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: request.state,
      nonce: request.nonce,
      code_challenge: request.codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return url.toString();
  }

  async exchange(request: ExchangeRequest): Promise<SocialProfile> {
    const token = await postForm('https://oauth2.googleapis.com/token', {
      grant_type: 'authorization_code',
      code: request.code,
      redirect_uri: request.redirectUri,
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      code_verifier: request.codeVerifier,
    });
    if (typeof token.id_token !== 'string') throw new OAuthProviderError('no id_token in the token response');
    try {
      const identity = await verifyGoogleIdToken(token.id_token, {
        clientId: this.credentials.clientId,
        nonce: request.nonce,
        jwks: this.jwks,
      });
      return identity;
    } catch (error) {
      if (error instanceof IdTokenError) throw new OAuthProviderError(error.message);
      throw error;
    }
  }
}

export class FacebookClient implements OAuthProviderClient {
  static readonly VERSION = 'v21.0';

  constructor(private readonly credentials: ProviderCredentials) {}

  authorizationUrl(request: AuthorizationRequest): string {
    const url = new URL(`https://www.facebook.com/${FacebookClient.VERSION}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: this.credentials.clientId,
      redirect_uri: request.redirectUri,
      response_type: 'code',
      scope: 'email,public_profile',
      state: request.state,
      code_challenge: request.codeChallenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async exchange(request: ExchangeRequest): Promise<SocialProfile> {
    const token = await postForm(`https://graph.facebook.com/${FacebookClient.VERSION}/oauth/access_token`, {
      code: request.code,
      redirect_uri: request.redirectUri,
      client_id: this.credentials.clientId,
      client_secret: this.credentials.clientSecret,
      code_verifier: request.codeVerifier,
    });
    const accessToken = token.access_token;
    if (typeof accessToken !== 'string') throw new OAuthProviderError('no access_token in the token response');

    const me = new URL(`https://graph.facebook.com/${FacebookClient.VERSION}/me`);
    me.search = new URLSearchParams({
      fields: 'id,email,first_name,last_name',
      appsecret_proof: appSecretProof(accessToken, this.credentials.clientSecret),
    }).toString();
    const response = await fetch(me, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const profile = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok || !profile || typeof profile.id !== 'string') throw new OAuthProviderError(`Graph /me answered ${response.status}`);
    const email = typeof profile.email === 'string' ? profile.email.toLowerCase() : null;
    return {
      subject: profile.id,
      email,
      // Facebook only returns an email it has confirmed.
      emailVerified: email !== null,
      firstName: typeof profile.first_name === 'string' ? profile.first_name : null,
      lastName: typeof profile.last_name === 'string' ? profile.last_name : null,
    };
  }
}
