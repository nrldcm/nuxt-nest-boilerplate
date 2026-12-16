// The real server.mjs, started as a child process, against a fake provider and a fake core (plain http servers).
// What it proves: the session id changes at sign-in, sessions are capped, roles follow the refreshed id_token, a missing
// check is a refusal, and the status route never moves money (only the POST with the csrf token does).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }
const CLIENT = 'client-1'
const listen = (server) => new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)))
const readBody = async (req) => { let raw = ''; for await (const c of req) raw += c; return raw }

let issuer, apiUrl, appUrl, child, providerServer, coreServer
const state = { roles: {}, expiresIn: 3600, check: 'needed', approval: 'pending', notes: 0 } // what the fakes answer, per test
const nonces = new Map() // code -> nonce

const idToken = (claims) => {
  const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const head = `${part({ alg: 'ES256', kid: 'k1' })}.${part({ iss: issuer, aud: CLIENT, azp: CLIENT, exp: Math.floor(Date.now() / 1000) + 300, ...claims })}`
  return `${head}.${sign('sha256', Buffer.from(head), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

before(async () => {
  providerServer = createServer(async (req, res) => {
    const send = (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.url === '/.well-known/openid-configuration') return send({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` })
    if (req.url === '/jwks') return send({ keys: [jwk] })
    const form = new URLSearchParams(await readBody(req))
    const sub = form.get('code') ?? form.get('refresh_token').replace('refresh-', '')
    const refreshing = form.get('grant_type') === 'refresh_token'
    send({ access_token: `access-${sub}`, refresh_token: `refresh-${sub}`, expires_in: refreshing ? 3600 : state.expiresIn, id_token: idToken({ sub, name: sub, email: `${sub}@x.test`, roles: state.roles[sub] ?? [], ...(refreshing ? {} : { nonce: nonces.get(sub) }) }) })
  })
  coreServer = createServer(async (req, res) => {
    await readBody(req)
    const send = (body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (state.check === 'revoked') return send({ message: 'The session has ended', errorCode: 'unauthorized' }, 401)
    if (req.url.endsWith('/step-up/start')) return send(state.check === 'needed' ? { mfaToken: 'mfa-1', methods: [{ type: 'approve' }] } : { stepUpToken: null })
    if (req.url.endsWith('/approve/start')) return send({ number: 42, expiresInSeconds: 120 })
    if (req.url.endsWith('/approve/status')) return send({ status: state.approval })
    if (req.url.endsWith('/sso/notifications')) { state.notes++; return send({}) }
    send({ message: 'not here' }, 404)
  })
  issuer = `http://127.0.0.1:${await listen(providerServer)}`
  apiUrl = `http://127.0.0.1:${await listen(coreServer)}`
  const probe = createServer(); const port = await listen(probe); probe.close()
  appUrl = `http://localhost:${port}`
  child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port), ISSUER: issuer, API_URL: apiUrl, CLIENT_ID: CLIENT, CLIENT_SECRET: 's', DB_FILE: ':memory:' }, stdio: 'ignore',
  })
  for (let i = 0; i < 50; i++) { if (await fetch(appUrl + '/style.css').then((r) => r.ok, () => false)) break; await new Promise((r) => setTimeout(r, 100)) }
})
after(() => { child?.kill(); providerServer?.close(); coreServer?.close() })

/** One browser: keeps the app's cookie, never follows redirects. */
function browser() {
  let cookie = ''
  const go = async (path, { method = 'GET', form } = {}) => {
    const res = await fetch(appUrl + path, { method, redirect: 'manual', headers: { cookie, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    return { status: res.status, location: res.headers.get('location'), setCookie: set, text: await res.text() }
  }
  const csrf = async () => (await go('/')).text.match(/name="csrf" value="([\w-]+)"/)[1]
  const signIn = async (sub) => {
    const login = await go('/login')
    const url = new URL(login.location)
    nonces.set(sub, url.searchParams.get('nonce'))
    return go(`/callback?code=${sub}&state=${url.searchParams.get('state')}&iss=${encodeURIComponent(issuer)}`)
  }
  return { go, csrf, signIn, cookie: () => cookie }
}

test('the session id changes at sign-in, the cookie is httpOnly, and a callback without iss is refused', async () => {
  const b = browser()
  await b.go('/')
  const before = b.cookie()
  const done = await b.signIn('ana')
  assert.equal(done.status, 303)
  assert.notEqual(b.cookie(), before)
  assert.match(done.setCookie, /HttpOnly/)
  assert.doesNotMatch(done.setCookie, /Secure/) // the app's address is http here
  assert.match((await b.go('/')).text, /Send money/)
  // The old id means nothing now.
  const old = await fetch(appUrl + '/', { headers: { cookie: before } })
  assert.doesNotMatch(await old.text(), /Send money/)

  const c = browser()
  const login = await c.go('/login')
  const bare = await c.go(`/callback?code=ana&state=${new URL(login.location).searchParams.get('state')}`)
  assert.equal(bare.status, 400)
})

test('only 1,000 sessions are kept: the least recently used one is forgotten', async () => {
  const b = browser()
  await b.signIn('ben')
  assert.match((await b.go('/')).text, /Send money/)
  await b.go('/') // touched, so it is the newest
  for (let i = 0; i < 20; i++) await Promise.all(Array.from({ length: 50 }, () => fetch(appUrl + '/').then((r) => r.text())))
  assert.doesNotMatch((await b.go('/')).text, /Send money/)
})

test('when the core asks for no check, money is not sent', async () => {
  const sender = browser(); const other = browser()
  await sender.signIn('cara'); await other.signIn('dan')
  state.check = 'none'
  const send = await sender.go('/send', { method: 'POST', form: { csrf: await sender.csrf(), recipient: 'dan', amount: '10', note: '', key: 'a-request-key-0001' } })
  state.check = 'needed'
  assert.equal(send.status, 400)
  assert.match(send.text, /did not ask for a check/)
  assert.match((await sender.go('/')).text, /₱10,000\.00/) // nothing left the balance
})

test('the status route moves nothing; the POST with the csrf token finishes the action once', async () => {
  const sender = browser(); const other = browser()
  await sender.signIn('eve'); await other.signIn('fay')
  const csrf = await sender.csrf()
  assert.equal((await sender.go('/send', { method: 'POST', form: { csrf, recipient: 'fay', amount: '100', note: '', key: 'a-request-key-0002' } })).location, '/verify')
  await sender.go('/verify/approve', { method: 'POST', form: { csrf } })
  state.approval = 'approved'
  for (let i = 0; i < 3; i++) assert.deepEqual(JSON.parse((await sender.go('/verify/status')).text), { state: 'approved' })
  assert.match((await sender.go('/')).text, /₱10,000\.00/) // still all there: a GET does not send
  assert.equal((await sender.go('/verify/finish', { method: 'POST', form: { csrf: 'wrong' } })).status, 400)
  assert.equal((await sender.go('/verify/finish', { method: 'POST', form: { csrf } })).location, '/')
  assert.equal((await sender.go('/verify/finish', { method: 'POST', form: { csrf } })).location, '/') // nothing to finish any more
  assert.match((await sender.go('/')).text, /₱9,900\.00/)
  state.approval = 'pending'
})

test('roles follow the refreshed id_token: a removed approver role stops working', async () => {
  state.roles.gus = ['admin']
  state.expiresIn = 30 // short, so the next call refreshes
  const b = browser()
  await b.signIn('gus')
  state.expiresIn = 3600
  assert.equal((await b.go('/approvals')).status, 200)
  state.roles.gus = []
  // /send reaches the core with the token, which is when it is renewed
  const csrf = await b.csrf()
  await b.go('/send', { method: 'POST', form: { csrf, recipient: 'ana', amount: '1', note: '', key: 'a-request-key-0003' } })
  assert.equal((await b.go('/approvals')).status, 403)
})

test('the CSP stays strict, and lets Sign out (a post that is redirected to the core) go through', async () => {
  const csp = (await fetch(appUrl + '/')).headers.get('content-security-policy')
  assert.match(csp, /script-src 'self'; style-src 'self'/)
  assert.doesNotMatch(csp, /unsafe-/)
  assert.ok(csp.includes(`form-action 'self' ${issuer};`)) // without the core's address the browser refuses the sign-out post
})

test('files outside public/ are not served, not even by a path that starts with the same letters', async () => {
  for (const path of ['/../server.mjs', '/..%2fserver.mjs', '/../public-secret.css']) {
    const res = await fetch(appUrl + path, { redirect: 'manual' })
    assert.doesNotMatch(await res.text(), /createServer|moves play money/)
  }
})

test('when the core ends the session (401), the person is sent to sign in again instead of seeing an error', async () => {
  const b = browser()
  await b.signIn('ivy')
  state.check = 'revoked'
  const sent = await b.go('/send', { method: 'POST', form: { csrf: await b.csrf(), recipient: 'ana', amount: '5', note: '', key: 'a-request-key-0004' } })
  state.check = 'needed'
  assert.equal(sent.location, '/')
  const home = await b.go('/')
  assert.match(home.text, /Please sign in again/)
  assert.doesNotMatch(home.text, /Send money/)
})
