import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcFailure } from '../../server/utils/errors'
import {
  authorizeRequestFromQuery,
  cachedPublic,
  clearSsoCache,
  clientCredentials,
  errorPagePath,
  errorRedirect,
  oauthError,
  promptValues,
  readForm
} from '../../server/utils/sso-flow'
import type { Upstream } from '../../server/utils/upstream'
import { errorsByField, linesToList } from '../../app/utils/sso'

interface FakeEvent {
  headers: Record<string, string>
  body?: string
}

function event(headers: Record<string, string>, body?: string): H3Event {
  return { headers, body } as unknown as H3Event
}

beforeEach(() => {
  // Nitro auto-imports, provided here as the plain functions the helpers need.
  vi.stubGlobal('getRequestHeader', (e: FakeEvent, name: string) => e.headers[name])
  vi.stubGlobal('readRawBody', async (e: FakeEvent) => e.body)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function basic(id: string, secret: string): string {
  return `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`
}

describe('authorizeRequestFromQuery', () => {
  it('maps the OAuth parameters to the API request', () => {
    expect(authorizeRequestFromQuery({
      client_id: 'app',
      redirect_uri: 'https://app.example.com/cb',
      response_type: 'code',
      scope: 'openid email',
      state: 's',
      nonce: 'n',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      prompt: 'login',
      max_age: '300'
    })).toEqual({
      clientId: 'app',
      redirectUri: 'https://app.example.com/cb',
      responseType: 'code',
      scope: 'openid email',
      state: 's',
      nonce: 'n',
      codeChallenge: 'c',
      codeChallengeMethod: 'S256',
      prompt: 'login',
      maxAge: 300
    })
  })

  it('needs a client and a redirect URI', () => {
    expect(authorizeRequestFromQuery({ client_id: 'app' })).toBeNull()
    expect(authorizeRequestFromQuery({ redirect_uri: 'https://app.example.com/cb' })).toBeNull()
  })

  it('drops repeated, oversized and malformed values', () => {
    const request = authorizeRequestFromQuery({
      client_id: 'app',
      redirect_uri: 'https://app.example.com/cb',
      state: ['a', 'b'],
      nonce: 'x'.repeat(3000),
      max_age: '-1'
    })
    expect(request).toEqual({ clientId: 'app', redirectUri: 'https://app.example.com/cb' })
  })

  it('treats a repeated client_id as missing', () => {
    expect(authorizeRequestFromQuery({ client_id: ['a', 'b'], redirect_uri: 'https://app.example.com/cb' })).toBeNull()
  })

  it('splits prompt values', () => {
    expect(promptValues({ clientId: 'a', redirectUri: 'b', prompt: 'login  consent' })).toEqual(['login', 'consent'])
    expect(promptValues({ clientId: 'a', redirectUri: 'b' })).toEqual([])
  })
})

describe('oauthError', () => {
  it('keeps OAuth errors the API marked, with whether they may be redirected', () => {
    const failure = new RpcFailure(400, 'The code is invalid', { errorCode: 'invalid_grant', upstreamBody: { oauth: true, redirect: false } })
    expect(oauthError(failure)).toEqual({ status: 400, error: 'invalid_grant', description: 'The code is invalid', redirect: false })
    const redirectable = new RpcFailure(400, 'Unknown scope', { errorCode: 'invalid_scope', upstreamBody: { oauth: true, redirect: true } })
    expect(oauthError(redirectable).redirect).toBe(true)
  })

  it('does not pass on error codes outside the OAuth set', () => {
    const failure = new RpcFailure(400, 'Bad input', { errorCode: 'VALIDATION_FAILED', upstreamBody: { oauth: true } })
    expect(oauthError(failure)).toEqual({ status: 400, error: 'invalid_request', description: 'The request is invalid', redirect: false })
  })

  it('maps a disabled feature, throttling and unknown failures', () => {
    expect(oauthError(new RpcFailure(404, 'Not found')).error).toBe('invalid_request')
    expect(oauthError(new RpcFailure(404, 'Not found')).redirect).toBe(false)
    expect(oauthError(new RpcFailure(429, 'Slow down')).error).toBe('temporarily_unavailable')
    expect(oauthError(new Error('boom'))).toEqual({ status: 500, error: 'server_error', description: 'The server could not complete the request', redirect: true })
  })
})

describe('errorRedirect', () => {
  it('adds the error, state and issuer and keeps the app query', () => {
    const url = new URL(errorRedirect('https://app.example.com/cb?x=1', { error: 'access_denied', description: 'No' }, 'st', 'https://secure.example.com'))
    expect(url.origin + url.pathname).toBe('https://app.example.com/cb')
    expect(Object.fromEntries(url.searchParams)).toEqual({ x: '1', error: 'access_denied', error_description: 'No', state: 'st', iss: 'https://secure.example.com' })
  })

  it('leaves out a missing state and issuer', () => {
    const url = new URL(errorRedirect('https://app.example.com/cb', { error: 'login_required', description: 'Sign in' }, undefined, undefined))
    expect(url.searchParams.has('state')).toBe(false)
    expect(url.searchParams.has('iss')).toBe(false)
  })

  it('builds the local error page path', () => {
    expect(errorPagePath('invalid_redirect_uri')).toBe('/sso-error?reason=invalid_redirect_uri')
  })
})

describe('clientCredentials', () => {
  it('reads client_secret_basic and decodes both parts', () => {
    const form = new URLSearchParams()
    expect(clientCredentials(event({ authorization: basic('my%20app', 's%3Acret') }), form)).toEqual({ clientId: 'my app', clientSecret: 's:cret', basic: true })
  })

  it('reads client_secret_post', () => {
    const form = new URLSearchParams({ client_id: 'app', client_secret: 'secret' })
    expect(clientCredentials(event({}), form)).toEqual({ clientId: 'app', clientSecret: 'secret', basic: false })
  })

  it('reads a public client with no secret', () => {
    const form = new URLSearchParams({ client_id: 'spa' })
    expect(clientCredentials(event({}), form)).toEqual({ clientId: 'spa', clientSecret: undefined, basic: false })
  })

  it('refuses two authentication methods at once', () => {
    const form = new URLSearchParams({ client_secret: 'other' })
    expect(clientCredentials(event({ authorization: basic('app', 'secret') }), form)).toBeNull()
  })

  it('refuses a body client_id that differs from the Basic one', () => {
    const form = new URLSearchParams({ client_id: 'other' })
    expect(clientCredentials(event({ authorization: basic('app', 'secret') }), form)).toBeNull()
  })

  it('refuses Basic credentials without a separator or with bad encoding', () => {
    const noColon = `Basic ${Buffer.from('appsecret').toString('base64')}`
    expect(clientCredentials(event({ authorization: noColon }), new URLSearchParams())).toBeNull()
    expect(clientCredentials(event({ authorization: basic('app', '%E0%A4%A') }), new URLSearchParams())).toBeNull()
  })
})

describe('readForm', () => {
  const form = 'application/x-www-form-urlencoded'

  it('reads a form body', async () => {
    const parsed = await readForm(event({ 'content-type': `${form}; charset=utf-8` }, 'grant_type=authorization_code&code=abc'))
    expect(parsed?.get('grant_type')).toBe('authorization_code')
    expect(parsed?.get('code')).toBe('abc')
  })

  it('refuses other content types', async () => {
    expect(await readForm(event({ 'content-type': 'application/json' }, '{"code":"abc"}'))).toBeNull()
    expect(await readForm(event({}, 'code=abc'))).toBeNull()
  })

  it('refuses repeated parameters', async () => {
    expect(await readForm(event({ 'content-type': form }, 'code=a&code=b'))).toBeNull()
  })

  it('refuses a body over 16 KB', async () => {
    expect(await readForm(event({ 'content-type': form }, `code=${'a'.repeat(17 * 1024)}`))).toBeNull()
  })

  it('accepts an empty body', async () => {
    expect([...(await readForm(event({ 'content-type': form }, undefined)) ?? new URLSearchParams([['x', 'y']])).keys()]).toEqual([])
  })
})

describe('cachedPublic', () => {
  afterEach(() => clearSsoCache())

  it('caches the metadata for five minutes', async () => {
    let calls = 0
    const upstream = {
      async request() {
        calls++
        return { status: 200, body: { issuer: `https://secure.example.com/${calls}` }, requestId: 'r' }
      }
    } as unknown as Upstream
    expect(await cachedPublic(upstream, '/api/v1/sso/metadata', 0)).toEqual({ issuer: 'https://secure.example.com/1' })
    expect(await cachedPublic(upstream, '/api/v1/sso/metadata', 299_000)).toEqual({ issuer: 'https://secure.example.com/1' })
    expect(await cachedPublic(upstream, '/api/v1/sso/metadata', 301_000)).toEqual({ issuer: 'https://secure.example.com/2' })
    expect(calls).toBe(2)
  })
})

describe('admin form helpers', () => {
  it('turns lines into a trimmed list without blanks or repeats', () => {
    expect(linesToList(' https://a.example/cb \r\n\nhttps://b.example/cb\nhttps://a.example/cb\n')).toEqual(['https://a.example/cb', 'https://b.example/cb'])
  })

  it('groups per-item errors under their field', () => {
    expect(errorsByField({ 'redirectUris.1': 'bad URI', 'redirectUris.3': 'other', 'name': 'enter a name' })).toEqual({ redirectUris: 'bad URI', name: 'enter a name' })
  })
})
