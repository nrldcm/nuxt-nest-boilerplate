import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { authorizationUrl, checkCallback, createProvider, pkce, randomToken, verifyIdToken } from '../lib/oidc.mjs'

const ISSUER = 'https://secure.example.test'
const CLIENT = 'client-1'
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const getKey = async () => publicKey

function idToken(claims, { key = privateKey, alg = 'ES256' } = {}) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = `${part({ alg, kid: 'k1' })}.${part(claims)}`
  return `${head}.${sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}
const good = (extra = {}) => ({ iss: ISSUER, aud: CLIENT, azp: CLIENT, sub: 'u1', exp: Math.floor(Date.now() / 1000) + 300, nonce: 'n-1', ...extra })
const check = (token, extra = {}) => verifyIdToken(token, { issuer: ISSUER, clientId: CLIENT, nonce: 'n-1', getKey, ...extra })

test('PKCE: the challenge is the SHA-256 of a verifier that stays on the server', () => {
  const { verifier, challenge } = pkce()
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'))
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(pkce().verifier, verifier)
  assert.notEqual(randomToken(), randomToken())
})

test('the authorization address carries the code flow, PKCE, state and nonce', () => {
  const url = new URL(authorizationUrl({ authorization_endpoint: `${ISSUER}/oauth2/authorize` }, { clientId: CLIENT, redirectUri: 'http://localhost:4100/callback', scope: 'openid api', state: 's', nonce: 'n', challenge: 'c' }))
  assert.equal(url.origin + url.pathname, `${ISSUER}/oauth2/authorize`)
  assert.deepEqual(Object.fromEntries(url.searchParams), { response_type: 'code', client_id: CLIENT, redirect_uri: 'http://localhost:4100/callback', scope: 'openid api', state: 's', nonce: 'n', code_challenge: 'c', code_challenge_method: 'S256' })
})

test('the callback must carry the state we stored, and come from our issuer', () => {
  const expected = { state: 'abc', issuer: ISSUER }
  assert.equal(checkCallback(new URLSearchParams({ code: 'x', state: 'abc', iss: ISSUER }), expected), 'x')
  assert.throws(() => checkCallback(new URLSearchParams({ code: 'x', state: 'abc' }), expected), /issuer/) // the core always sends iss
  assert.throws(() => checkCallback(new URLSearchParams({ code: 'x', state: 'other' }), expected), /state/)
  assert.throws(() => checkCallback(new URLSearchParams({ code: 'x' }), expected), /state/)
  assert.throws(() => checkCallback(new URLSearchParams({ code: 'x', state: 'abc' }), { issuer: ISSUER }), /state/)
  assert.throws(() => checkCallback(new URLSearchParams({ code: 'x', state: 'abc', iss: 'https://evil.test' }), expected), /issuer/)
  assert.throws(() => checkCallback(new URLSearchParams({ error: 'access_denied', state: 'abc' }), expected), /access_denied/)
  assert.throws(() => checkCallback(new URLSearchParams({ state: 'abc', iss: ISSUER }), expected), /No code/)
})

test('a good id_token passes, with the nonce and at_hash checked', async () => {
  const accessToken = 'access-token-value'
  const at_hash = createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url')
  assert.equal((await check(idToken(good({ at_hash })), { accessToken })).sub, 'u1')
})

test('an id_token is refused for a wrong signature, algorithm, issuer, audience, expiry, nonce or at_hash', async () => {
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
  await assert.rejects(check(idToken(good(), { key: other })), /signature/)
  await assert.rejects(check(idToken(good(), { alg: 'none' })), /algorithm/)
  await assert.rejects(check(idToken(good({ iss: 'https://evil.test' }))), /iss/)
  await assert.rejects(check(idToken(good({ aud: 'someone-else', azp: undefined }))), /aud/)
  await assert.rejects(check(idToken(good({ azp: 'someone-else' }))), /azp/)
  await assert.rejects(check(idToken(good({ exp: Math.floor(Date.now() / 1000) - 600 }))), /exp/)
  await assert.rejects(check(idToken(good({ nonce: 'replayed' }))), /nonce/)
  await assert.rejects(check(idToken(good({ at_hash: 'AAAA' })), { accessToken: 'token' }), /at_hash/)
  await assert.rejects(check('not.a'), /not a token/)
})

test('the provider discovers once, refuses another issuer, and sends the secret with Basic', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: ISSUER, token_endpoint: `${ISSUER}/oauth2/token`, jwks_uri: `${ISSUER}/oauth2/jwks` })
    return Response.json({ access_token: 'a', expires_in: 900 })
  }
  const provider = createProvider({ issuer: ISSUER, fetch })
  assert.equal((await provider.token({ grant_type: 'refresh_token', refresh_token: 'r' }, { clientId: CLIENT, clientSecret: 'sec' })).access_token, 'a')
  await provider.token({ grant_type: 'refresh_token', refresh_token: 'r' }, { clientId: CLIENT, clientSecret: '' })
  assert.equal(calls.filter((c) => c.url.endsWith('openid-configuration')).length, 1)
  assert.equal(calls[1].init.headers.authorization, `Basic ${Buffer.from(`${CLIENT}:sec`).toString('base64')}`)
  assert.match(String(calls[2].init.body), /client_id=client-1/)
  const wrong = createProvider({ issuer: 'https://other.test', fetch })
  await assert.rejects(wrong.discover(), /Discovery failed|not https:\/\/other/)
})
