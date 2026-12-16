/** Where passkeys are accepted: the site name and domain the browser ties a passkey to, and the pages allowed to ask for one. */
export interface WebAuthnSettings {
  rpId: string;
  rpName: string;
  /** Exact origins (scheme, host and port) a sign-in or registration may come from. */
  origins: string[];
}

export interface WebAuthnEnv {
  NODE_ENV?: string;
  WEB_BASE_URL: string;
  MFA_ISSUER?: string | undefined;
  WEBAUTHN_RP_ID?: string | undefined;
  WEBAUTHN_RP_NAME?: string | undefined;
  WEBAUTHN_ORIGINS?: readonly string[] | undefined;
}

const isLocalHost = (hostname: string): boolean => hostname === 'localhost' || hostname.endsWith('.localhost');

/** The origin of a URL (no path), or null when it is not an http(s) URL. */
export function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The domain is the site's own host unless WEBAUTHN_RP_ID says otherwise; the allowed origins default to the web app's. */
export function webauthnSettings(env: WebAuthnEnv): WebAuthnSettings {
  const base = new URL(env.WEB_BASE_URL);
  const origins = env.WEBAUTHN_ORIGINS && env.WEBAUTHN_ORIGINS.length > 0 ? [...env.WEBAUTHN_ORIGINS] : [base.origin];
  return {
    rpId: (env.WEBAUTHN_RP_ID ?? base.hostname).toLowerCase(),
    rpName: env.WEBAUTHN_RP_NAME ?? env.MFA_ISSUER ?? 'Boilerplate',
    origins: [...new Set(origins)],
  };
}

/** What is wrong with the passkey settings, one message each (empty when they are fine). */
export function webauthnProblems(env: WebAuthnEnv): { key: 'WEBAUTHN_RP_ID' | 'WEBAUTHN_ORIGINS'; message: string }[] {
  const problems: { key: 'WEBAUTHN_RP_ID' | 'WEBAUTHN_ORIGINS'; message: string }[] = [];
  const production = env.NODE_ENV === 'production';
  if (env.WEBAUTHN_RP_ID && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(env.WEBAUTHN_RP_ID)) {
    problems.push({ key: 'WEBAUTHN_RP_ID', message: 'must be a domain name such as example.com, without https:// or a path' });
  }
  const explicit = env.WEBAUTHN_ORIGINS && env.WEBAUTHN_ORIGINS.length > 0;
  const candidates = explicit ? [...env.WEBAUTHN_ORIGINS!] : [env.WEB_BASE_URL];
  const key = 'WEBAUTHN_ORIGINS' as const;
  let rpId: string | undefined;
  try {
    rpId = webauthnSettings(env).rpId;
  } catch {
    return problems;
  }
  for (const candidate of candidates) {
    const origin = originOf(candidate);
    if (!origin) {
      problems.push({ key, message: `"${candidate}" must be an http(s) address such as https://app.example.com` });
      continue;
    }
    if (explicit && candidate.replace(/\/+$/, '') !== origin) {
      problems.push({ key, message: `"${candidate}" must be only the origin (${origin}), without a path` });
    }
    const url = new URL(origin);
    if (production && url.protocol === 'http:' && !isLocalHost(url.hostname)) {
      problems.push({ key, message: `"${origin}" must use https: passkeys do not work over plain http (only localhost is allowed)` });
    }
    if (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`)) {
      problems.push({ key: explicit ? key : 'WEBAUTHN_RP_ID', message: `"${origin}" is not on ${rpId}: the passkey domain must be the site's host or a parent of it` });
    }
  }
  return problems;
}
