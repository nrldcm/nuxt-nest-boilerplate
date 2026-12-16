// A tiny OpenID Connect client for trying single sign-on locally (docs/sso.md, "Try it locally"). Development only.
// No dependencies, Node built-ins only. It verifies what a real app must: state and iss on the callback, and the
// id_token's ES256 signature, iss, aud, azp, exp, nonce and at_hash.
//   node scripts/sso-test-client.mjs            then open http://localhost:4000
//   ISSUER=http://localhost:3001 PORT=4000 CLIENT_ID=… CLIENT_SECRET=… node scripts/sso-test-client.mjs
import { createServer } from 'node:http'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'

const ISSUER = process.env.ISSUER ?? 'http://localhost:3001'
const PORT = Number(process.env.PORT ?? 4000)
const BASE = `http://localhost:${PORT}`
const REDIRECT_URI = `${BASE}/callback`
const POST_LOGOUT_URI = `${BASE}/`

const b64url = buf => Buffer.from(buf).toString('base64url')
const random = () => b64url(randomBytes(32))
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** Client settings, pasted in the page so no restart is needed. */
const settings = { clientId: process.env.CLIENT_ID ?? '', clientSecret: process.env.CLIENT_SECRET ?? '', scope: 'openid profile email roles offline_access' }
/** One browser = one session, kept in memory. */
const sessions = new Map()
let metadata = null
let jwks = null

async function discover() {
  if (metadata) return metadata
  const res = await fetch(`${ISSUER}/.well-known/openid-configuration`)
  if (!res.ok) throw new Error(`discovery failed: ${res.status}`)
  metadata = await res.json()
  if (metadata.issuer !== ISSUER) throw new Error(`issuer mismatch: ${metadata.issuer}`)
  return metadata
}

async function keyFor(kid, retry = true) {
  const meta = await discover()
  if (!jwks) jwks = await (await fetch(meta.jwks_uri)).json()
  const jwk = jwks.keys.find(k => k.kid === kid)
  if (!jwk && retry) {
    jwks = null
    return keyFor(kid, false)
  }
  if (!jwk) throw new Error(`no JWKS key for kid ${kid}`)
  return createPublicKey({ key: jwk, format: 'jwk' })
}

/** Verifies an ES256 id_token the way a relying party must (OIDC Core 3.1.3.7). */
async function verifyIdToken(idToken, { nonce, accessToken }) {
  const [h, p, s] = idToken.split('.')
  const header = JSON.parse(Buffer.from(h, 'base64url'))
  const claims = JSON.parse(Buffer.from(p, 'base64url'))
  if (header.alg !== 'ES256') throw new Error(`unexpected alg ${header.alg}`)
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: await keyFor(header.kid), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))
  if (!ok) throw new Error('bad id_token signature')
  const now = Math.floor(Date.now() / 1000)
  const checks = {
    'iss matches': claims.iss === ISSUER,
    'aud is this client': claims.aud === settings.clientId || (Array.isArray(claims.aud) && claims.aud.includes(settings.clientId)),
    'azp is this client': claims.azp === undefined || claims.azp === settings.clientId,
    'not expired': claims.exp > now - 30,
    'nonce matches': nonce === undefined ? true : claims.nonce === nonce
  }
  if (accessToken && claims.at_hash) {
    const digest = createHash('sha256').update(accessToken).digest()
    checks['at_hash matches'] = claims.at_hash === b64url(digest.subarray(0, digest.length / 2))
  }
  const failed = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
  if (failed.length) throw new Error(`id_token checks failed: ${failed.join(', ')}`)
  return { header, claims, checks }
}

async function tokenRequest(params) {
  const meta = await discover()
  const body = new URLSearchParams(params)
  const headers = { 'content-type': 'application/x-www-form-urlencoded', 'accept': 'application/json' }
  if (settings.clientSecret) {
    const enc = v => encodeURIComponent(v)
    headers.authorization = `Basic ${Buffer.from(`${enc(settings.clientId)}:${enc(settings.clientSecret)}`).toString('base64')}`
  } else {
    body.set('client_id', settings.clientId)
  }
  const res = await fetch(meta.token_endpoint, { method: 'POST', headers, body })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, json }
}

function sessionOf(req, res) {
  const sid = /(?:^|;\s*)rp=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1]
  if (sid && sessions.has(sid)) return sessions.get(sid)
  const id = random()
  const session = { id, log: [] }
  sessions.set(id, session)
  res.setHeader('set-cookie', `rp=${id}; HttpOnly; SameSite=Lax; Path=/`)
  return session
}

function page(session, body) {
  const signedIn = session.tokens
  const log = session.log.slice(-12).reverse().map(l => `<li class="${l.ok ? 'ok' : 'bad'}"><b>${esc(l.step)}</b> ${esc(l.detail)}</li>`).join('')
  return `<!doctype html><meta charset="utf-8"><title>SSO test app</title>
<style>body{font:14px system-ui;max-width:900px;margin:2rem auto;padding:0 1rem}pre{background:#f4f4f5;padding:.75rem;overflow:auto;font-size:12px}
.ok{color:#15803d}.bad{color:#b91c1c}a.btn,button{display:inline-block;margin:.2rem .3rem .2rem 0;padding:.4rem .8rem;border:1px solid #888;border-radius:6px;background:#fff;color:#111;text-decoration:none;cursor:pointer}
input{width:100%;padding:.35rem;font:12px monospace;box-sizing:border-box}label{display:block;margin:.5rem 0 .2rem}fieldset{border:1px solid #ddd;border-radius:6px}</style>
<h1>SSO test app <small style="font-weight:normal;color:#666">${esc(BASE)} → ${esc(ISSUER)}</small></h1>
<fieldset><legend>Client</legend><form method="post" action="/settings">
<label>Client ID <input name="clientId" value="${esc(settings.clientId)}" required></label>
<label>Client secret (empty for a public app) <input name="clientSecret" value="${esc(settings.clientSecret)}" type="password"></label>
<label>Scope <input name="scope" value="${esc(settings.scope)}"></label>
<button>Save</button></form>
<p>Register the app with redirect URI <code>${esc(REDIRECT_URI)}</code> and sign-out redirect URI <code>${esc(POST_LOGOUT_URI)}</code>.</p></fieldset>
<p>
<a class="btn" href="/login">Sign in</a>
<a class="btn" href="/login?prompt=login">Sign in again (prompt=login)</a>
<a class="btn" href="/login?prompt=none">Silent check (prompt=none)</a>
${signedIn ? `<a class="btn" href="/userinfo">Userinfo</a><a class="btn" href="/refresh">Refresh</a><a class="btn" href="/replay">Replay last code</a><a class="btn" href="/revoke">Revoke</a><a class="btn" href="/logout">Sign out</a>` : ''}
<a class="btn" href="/reset">Forget local state</a>
</p>
${body ?? ''}
<h3>Log</h3><ul>${log || '<li>nothing yet</li>'}</ul>
${signedIn ? `<h3>Current tokens</h3><pre>${esc(JSON.stringify({ ...session.tokens, access_token: `${session.tokens.access_token?.slice(0, 24)}…`, refresh_token: session.tokens.refresh_token ? `${session.tokens.refresh_token.slice(0, 12)}…` : undefined, id_token: `${session.tokens.id_token?.slice(0, 24)}…` }, null, 2))}</pre>
<h3>id_token claims</h3><pre>${esc(JSON.stringify(session.idToken?.claims, null, 2))}</pre>` : ''}`
}

function note(session, step, ok, detail) {
  session.log.push({ step, ok, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) })
}

function redirect(res, to) {
  res.writeHead(302, { location: to })
  res.end()
}

async function readForm(req) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  return new URLSearchParams(raw)
}

const routes = {
  async 'GET /'(req, res, session, url) {
    if (url.searchParams.has('state') && session.logoutState) {
      note(session, 'logout', url.searchParams.get('state') === session.logoutState, `back from logout, state ${url.searchParams.get('state') === session.logoutState ? 'matches' : 'MISMATCH'}`)
      delete session.logoutState
      return redirect(res, '/')
    }
    return page(session)
  },
  async 'POST /settings'(req, res, session) {
    const form = await readForm(req)
    settings.clientId = form.get('clientId')?.trim() ?? ''
    settings.clientSecret = form.get('clientSecret')?.trim() ?? ''
    settings.scope = form.get('scope')?.trim() || 'openid'
    note(session, 'settings', true, `client ${settings.clientId} (${settings.clientSecret ? 'confidential' : 'public'})`)
    return redirect(res, '/')
  },
  async 'GET /login'(req, res, session, url) {
    if (!settings.clientId) {
      note(session, 'login', false, 'save a client ID first')
      return redirect(res, '/')
    }
    const meta = await discover()
    const verifier = random()
    session.pending = { state: random(), nonce: random(), verifier }
    const auth = new URL(meta.authorization_endpoint)
    auth.search = new URLSearchParams({
      response_type: 'code',
      client_id: settings.clientId,
      redirect_uri: REDIRECT_URI,
      scope: settings.scope,
      state: session.pending.state,
      nonce: session.pending.nonce,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      ...(url.searchParams.get('prompt') ? { prompt: url.searchParams.get('prompt') } : {})
    }).toString()
    note(session, 'authorize', true, `→ ${auth.origin}${auth.pathname}${url.searchParams.get('prompt') ? ` (prompt=${url.searchParams.get('prompt')})` : ''}`)
    return redirect(res, auth.toString())
  },
  async 'GET /callback'(req, res, session, url) {
    const q = Object.fromEntries(url.searchParams)
    const pending = session.pending
    delete session.pending
    if (!pending) {
      note(session, 'callback', false, 'no sign-in in progress')
      return redirect(res, '/')
    }
    if (q.state !== pending.state) {
      note(session, 'callback', false, 'state mismatch')
      return redirect(res, '/')
    }
    if (q.iss !== ISSUER) {
      note(session, 'callback', false, `iss parameter ${q.iss ?? 'missing'} (RFC 9207)`)
      return redirect(res, '/')
    }
    if (q.error) {
      note(session, 'callback', false, `${q.error}: ${q.error_description ?? ''}`)
      return redirect(res, '/')
    }
    note(session, 'callback', true, 'code received, state and iss match')
    const { status, json } = await tokenRequest({ grant_type: 'authorization_code', code: q.code, redirect_uri: REDIRECT_URI, code_verifier: pending.verifier })
    if (status !== 200) {
      note(session, 'token', false, `${status} ${JSON.stringify(json)}`)
      return redirect(res, '/')
    }
    session.lastCode = { code: q.code, verifier: pending.verifier }
    session.tokens = json
    note(session, 'token', true, `scope "${json.scope}", expires_in ${json.expires_in}, refresh_token ${json.refresh_token ? 'yes' : 'no'}`)
    try {
      session.idToken = await verifyIdToken(json.id_token, { nonce: pending.nonce, accessToken: json.access_token })
      note(session, 'id_token', true, `ES256 signature OK; ${Object.keys(session.idToken.checks).join(', ')}`)
    } catch (error) {
      note(session, 'id_token', false, error.message)
    }
    return redirect(res, '/')
  },
  async 'GET /userinfo'(req, res, session) {
    const meta = await discover()
    const r = await fetch(meta.userinfo_endpoint, { headers: { authorization: `Bearer ${session.tokens?.access_token}` } })
    const json = await r.json().catch(() => ({}))
    const subOk = json.sub === session.idToken?.claims.sub
    note(session, 'userinfo', r.ok && subOk, r.ok ? `sub ${subOk ? 'matches id_token' : 'MISMATCH'}` : `${r.status} ${JSON.stringify(json)}`)
    return page(session, `<h3>Userinfo</h3><pre>${esc(JSON.stringify(json, null, 2))}</pre>`)
  },
  async 'GET /refresh'(req, res, session) {
    if (!session.tokens?.refresh_token) {
      note(session, 'refresh', false, 'no refresh token (ask for offline_access)')
      return redirect(res, '/')
    }
    const old = session.tokens.refresh_token
    const { status, json } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: old })
    if (status !== 200) {
      note(session, 'refresh', false, `${status} ${JSON.stringify(json)}`)
      return redirect(res, '/')
    }
    session.tokens = json
    note(session, 'refresh', true, `new tokens; refresh token rotated: ${json.refresh_token !== old}`)
    if (json.id_token) {
      try {
        session.idToken = await verifyIdToken(json.id_token, { accessToken: json.access_token })
        note(session, 'id_token', true, 'refreshed id_token verified')
      } catch (error) {
        note(session, 'id_token', false, error.message)
      }
    }
    session.oldRefresh = old
    return redirect(res, '/')
  },
  async 'GET /replay'(req, res, session) {
    if (!session.lastCode) return redirect(res, '/')
    const { status, json } = await tokenRequest({ grant_type: 'authorization_code', code: session.lastCode.code, redirect_uri: REDIRECT_URI, code_verifier: session.lastCode.verifier })
    note(session, 'replay code', status === 400 && json.error === 'invalid_grant', `${status} ${json.error ?? ''} (expected 400 invalid_grant; the session from that code is now ended)`)
    return redirect(res, '/')
  },
  async 'GET /revoke'(req, res, session) {
    const meta = await discover()
    const token = session.tokens?.refresh_token ?? session.tokens?.access_token
    const body = new URLSearchParams({ token })
    const headers = { 'content-type': 'application/x-www-form-urlencoded' }
    if (settings.clientSecret) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`).toString('base64')}`
    else body.set('client_id', settings.clientId)
    const r = await fetch(meta.revocation_endpoint, { method: 'POST', headers, body })
    note(session, 'revoke', r.status === 200, `${r.status}`)
    return redirect(res, '/')
  },
  async 'GET /logout'(req, res, session) {
    const meta = await discover()
    const idToken = session.tokens?.id_token
    session.logoutState = random()
    delete session.tokens
    delete session.idToken
    const url = new URL(meta.end_session_endpoint)
    url.search = new URLSearchParams({ ...(idToken ? { id_token_hint: idToken } : { client_id: settings.clientId }), post_logout_redirect_uri: POST_LOGOUT_URI, state: session.logoutState }).toString()
    note(session, 'logout', true, '→ end_session_endpoint')
    return redirect(res, url.toString())
  },
  async 'GET /reset'(req, res, session) {
    delete session.tokens
    delete session.idToken
    delete session.lastCode
    session.log = []
    return redirect(res, '/')
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, BASE)
  const route = routes[`${req.method} ${url.pathname}`]
  if (!route) {
    res.writeHead(404).end('not found')
    return
  }
  const session = sessionOf(req, res)
  try {
    const html = await route(req, res, session, url)
    if (!res.headersSent && html !== undefined) res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  } catch (error) {
    note(session, 'error', false, error.message)
    if (!res.headersSent) redirect(res, '/')
  }
}).listen(PORT, () => console.log(`SSO test app on ${BASE} (issuer ${ISSUER})`))
