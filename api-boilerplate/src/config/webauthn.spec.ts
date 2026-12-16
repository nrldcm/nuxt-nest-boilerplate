import { loadEnv } from './env.js';
import { originOf, webauthnProblems, webauthnSettings, type WebAuthnEnv } from './webauthn.js';

const base: WebAuthnEnv = { NODE_ENV: 'development', WEB_BASE_URL: 'http://localhost:3001' };

describe('webauthnSettings', () => {
  it('derives the domain and the only allowed origin from WEB_BASE_URL', () => {
    expect(webauthnSettings(base)).toEqual({ rpId: 'localhost', rpName: 'Boilerplate', origins: ['http://localhost:3001'] });
    expect(webauthnSettings({ ...base, WEB_BASE_URL: 'https://App.Example.com/some/path', MFA_ISSUER: 'Acme' })).toEqual({ rpId: 'app.example.com', rpName: 'Acme', origins: ['https://app.example.com'] });
  });

  it('lets the environment set all three', () => {
    const settings = webauthnSettings({
      ...base,
      WEB_BASE_URL: 'https://app.example.com',
      WEBAUTHN_RP_ID: 'Example.com',
      WEBAUTHN_RP_NAME: 'Acme Bank',
      WEBAUTHN_ORIGINS: ['https://app.example.com', 'https://www.example.com', 'https://app.example.com'],
    });
    expect(settings).toEqual({ rpId: 'example.com', rpName: 'Acme Bank', origins: ['https://app.example.com', 'https://www.example.com'] });
  });
});

describe('webauthnProblems', () => {
  const production: WebAuthnEnv = { ...base, NODE_ENV: 'production', WEB_BASE_URL: 'https://app.example.com' };
  const messages = (env: WebAuthnEnv) => webauthnProblems(env).map((p) => `${p.key}: ${p.message}`);

  it('accepts the defaults, https origins and localhost', () => {
    expect(webauthnProblems(base)).toEqual([]);
    expect(webauthnProblems(production)).toEqual([]);
    expect(webauthnProblems({ ...production, WEBAUTHN_RP_ID: 'example.com', WEBAUTHN_ORIGINS: ['https://app.example.com', 'https://example.com'] })).toEqual([]);
    expect(webauthnProblems({ ...production, WEB_BASE_URL: 'http://localhost:3001' })).toEqual([]);
    expect(webauthnProblems({ ...production, WEB_BASE_URL: 'http://app.localhost:3001' })).toEqual([]);
  });

  it('refuses http origins other than localhost in production, and only there', () => {
    expect(messages({ ...production, WEB_BASE_URL: 'http://app.example.com' })).toEqual([expect.stringContaining('must use https')]);
    expect(messages({ ...production, WEBAUTHN_ORIGINS: ['http://app.example.com'] })).toEqual([expect.stringContaining('must use https')]);
    expect(webauthnProblems({ ...base, WEB_BASE_URL: 'http://app.example.com' })).toEqual([]);
  });

  it('refuses origins that are not on the passkey domain, or that carry a path', () => {
    expect(messages({ ...production, WEBAUTHN_RP_ID: 'other.com' })[0]).toContain('is not on other.com');
    expect(messages({ ...production, WEBAUTHN_ORIGINS: ['https://evil.com'] })[0]).toContain('is not on app.example.com');
    expect(messages({ ...production, WEBAUTHN_ORIGINS: ['https://app.example.com/login'] })[0]).toContain('without a path');
    expect(messages({ ...production, WEBAUTHN_ORIGINS: ['ftp://app.example.com', 'nonsense'] })).toHaveLength(2);
    // "notexample.com" is not a subdomain of example.com.
    expect(messages({ ...production, WEBAUTHN_RP_ID: 'example.com', WEBAUTHN_ORIGINS: ['https://notexample.com'] })[0]).toContain('is not on example.com');
  });

  it('refuses a domain that is a URL', () => {
    expect(messages({ ...production, WEBAUTHN_RP_ID: 'https://example.com' })[0]).toContain('must be a domain name');
  });

  it('is part of the environment check', () => {
    const required = { DB_USERNAME: 'u', DB_PASSWORD: 'p', DB_NAME: 'd', JWT_ACCESS_SECRET: 'j'.repeat(40), MFA_ENCRYPTION_KEY: 'm'.repeat(40), OTP_PEPPER: 'o'.repeat(40) };
    expect(loadEnv({ ...required, WEBAUTHN_ORIGINS: 'https://a.example.com/, https://b.example.com', WEBAUTHN_RP_ID: 'example.com', WEB_BASE_URL: 'https://a.example.com' } as NodeJS.ProcessEnv).WEBAUTHN_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com']);
    expect(() => loadEnv({ ...required, WEBAUTHN_ORIGINS: 'http://a.example.com', NODE_ENV: 'production', JWT_ACCESS_SECRET: 'Zq8vK2mXw9Lp4RtYc7Nb1HdFg5JsAe3U', MFA_ENCRYPTION_KEY: 'Yt6uI0oPa8SdFg2HjKl5ZxCv9BnMq4We', OTP_PEPPER: 'Rt5yU8iOp2AsDf6GhJk0LzXc3VbNm7Qw' } as NodeJS.ProcessEnv)).toThrow(/WEBAUTHN_ORIGINS/);
  });
});

describe('originOf', () => {
  it('keeps the scheme, host and port only', () => {
    expect(originOf('https://app.example.com:8443/a/b?c=d')).toBe('https://app.example.com:8443');
    expect(originOf('javascript:alert(1)')).toBeNull();
    expect(originOf('')).toBeNull();
  });
});
