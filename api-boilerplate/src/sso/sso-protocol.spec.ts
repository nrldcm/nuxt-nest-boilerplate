import { createHash } from 'node:crypto';
import { accessTokenHash, hasScope, parseScope, redirectUriProblem } from './sso-protocol.js';

describe('redirectUriProblem', () => {
  it.each([
    'https://app.example.com/callback',
    'https://app.example.com:8443/auth/callback?tenant=a',
    'http://127.0.0.1:4000/callback',
    'http://localhost:4000/callback',
    'http://[::1]:4000/callback',
  ])('accepts %s for any client', (uri) => {
    expect(redirectUriProblem(uri, 'confidential')).toBeNull();
    expect(redirectUriProblem(uri, 'public')).toBeNull();
  });

  it.each([
    ['not-a-url', 'is not an absolute URL'],
    ['http://app.example.com/callback', 'loopback'],
    ['https://app.example.com/callback#frag', 'fragment'],
    ['https://app.example.com/callback#', 'fragment'],
    ['https://user:pw@app.example.com/callback', 'credentials'],
    ['https://*.example.com/callback', 'wildcards'],
    ['javascript:alert(1)', 'https'],
    ['data:text/html,hi', 'https'],
  ])('refuses %s', (uri, problem) => {
    expect(redirectUriProblem(uri, 'public')).toContain(problem);
  });

  it('allows a reverse-domain custom scheme only for public clients', () => {
    expect(redirectUriProblem('com.example.app:/callback', 'public')).toBeNull();
    expect(redirectUriProblem('com.example.app:/callback', 'confidential')).toContain('https');
    expect(redirectUriProblem('myapp:/callback', 'public')).toContain('reverse-domain');
  });
});

describe('scopes', () => {
  it('parses a space-separated scope without duplicates or empty entries', () => {
    expect(parseScope('openid  profile openid')).toEqual(['openid', 'profile']);
    expect(parseScope(undefined)).toEqual([]);
  });

  it('matches whole scope names only', () => {
    expect(hasScope({ scope: 'openid api' }, 'api')).toBe(true);
    expect(hasScope({ scope: 'openid apis' }, 'api')).toBe(false);
    expect(hasScope({ scope: ['api'] }, 'api')).toBe(false);
    expect(hasScope({}, 'api')).toBe(false);
  });
});

describe('accessTokenHash', () => {
  it('is the base64url left half of the SHA-256 (OIDC Core 3.1.3.6)', () => {
    const digest = createHash('sha256').update('token').digest();
    expect(accessTokenHash('token')).toBe(digest.subarray(0, 16).toString('base64url'));
  });
});
