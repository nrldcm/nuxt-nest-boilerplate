// A small app that signs people in through the core's single sign-on and moves play money between them.
// Node built-ins only: node server.mjs   (see README.md for the setup)
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorizationUrl, checkCallback, createProvider, pkce, ProviderError, randomToken, verifyIdToken } from './lib/oidc.mjs'
import { signInHelp } from './lib/setup.mjs'
import { createCore, CoreError } from './lib/core.mjs'
import { AppError, openStore } from './lib/store.mjs'
import { formatMinor, parseAmount } from './lib/money.mjs'
import { APPROVAL_ABOVE, approveSummary, canDecide, isApprover, sendSummary } from './lib/rules.mjs'
import { render } from './lib/ui/index.mjs'
import { themeOf } from './lib/ui/shell.mjs'
import { KNOWN_METHODS } from './lib/ui/screens/verify.mjs'

const here = dirname(fileURLToPath(import.meta.url))
if (existsSync(join(here, '.env'))) process.loadEnvFile(join(here, '.env'))

const PORT = Number(process.env.PORT ?? 4100)
const BASE = (process.env.BASE_URL ?? `http://localhost:${PORT}`).replace(/\/$/, '') // the address people use; https in production
const ISSUER = (process.env.ISSUER ?? 'http://localhost:3001').replace(/\/$/, '')
const API_URL = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const CLIENT_ID = process.env.CLIENT_ID ?? ''
const CLIENT_SECRET = process.env.CLIENT_SECRET ?? ''
const APPROVER_ROLES = (process.env.APPROVER_ROLES ?? 'admin,manager').split(',').map((r) => r.trim()).filter(Boolean)
const DB_FILE = process.env.DB_FILE ?? join(here, 'data', 'app.db')
const CORE_NAME = process.env.CORE_NAME ?? 'Console' // what the dashboard is called on the sign-in button
const SCOPE = 'openid profile email roles offline_access api notifications'
const REDIRECT_URI = `${BASE}/callback`

if (!CLIENT_ID) {
  console.error('Set CLIENT_ID (and CLIENT_SECRET) in .env: register this app in the dashboard first. See README.md.')
  process.exit(1)
}
if (DB_FILE !== ':memory:') mkdirSync(dirname(DB_FILE), { recursive: true })

const provider = createProvider({ issuer: ISSUER })
const core = createCore({ apiUrl: API_URL })
const store = openStore(DB_FILE)
/** One entry per browser, in memory: tokens never reach the browser, only the random session id (an httpOnly cookie). */
const sessions = new Map()

// ---- sessions, tokens, pages -------------------------------------------------------------------------------------

// Browsers share cookies between the ports of one host, so on localhost a plain `sid` here would overwrite the dashboard's.
const SESSION_COOKIE = 'sample_sid'
const THEME_COOKIE = 'sample_theme'
const cookieOf = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1]
const SECURE = BASE.startsWith('https:') ? '; Secure' : '' // the browser then never sends the cookies over plain http

// In memory, so bounded: a session that has been idle for 8 hours is forgotten, and there are at most 1,000 of them
// (the oldest goes first; visitors who never sign in would otherwise fill the memory).
const SESSION_IDLE_MS = 8 * 3600_000
const SESSION_MAX = 1000

function newSession(res) {
  const session = { id: randomToken(), csrf: randomToken(), toasts: [], seen: Date.now() }
  sessions.set(session.id, session)
  while (sessions.size > SESSION_MAX) sessions.delete(sessions.keys().next().value)
  res.setHeader('set-cookie', `${SESSION_COOKIE}=${session.id}; HttpOnly; SameSite=Lax; Path=/${SECURE}`)
  return session
}

function sessionOf(req, res) {
  const known = sessions.get(cookieOf(req, SESSION_COOKIE) ?? '')
  if (known && Date.now() - known.seen < SESSION_IDLE_MS) {
    known.seen = Date.now()
    sessions.delete(known.id) // re-insert, so Map order is "least recently used first"
    sessions.set(known.id, known)
    return known
  }
  if (known) sessions.delete(known.id)
  return newSession(res)
}

/** After signing in the person gets a new session id (and csrf token), so an id planted earlier is worthless. */
function renewSession(res, old) {
  sessions.delete(old.id)
  const fresh = newSession(res)
  fresh.toasts = old.toasts
  return fresh
}

const rolesOf = (claims) => (Array.isArray(claims.roles) ? claims.roles : [])
const signedIn = (session) => !!session.tokens && !!session.user
const toast = (session, kind, title, text) => session.toasts.push({ kind, title, text })

/** The access token, renewed with the refresh token shortly before it runs out. */
async function accessToken(session) {
  const t = session.tokens
  if (t.expiresAt - Date.now() < 60_000 && t.refresh) {
    const fresh = await provider.token({ grant_type: 'refresh_token', refresh_token: t.refresh }, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET })
    session.tokens = { access: fresh.access_token, refresh: fresh.refresh_token ?? t.refresh, idToken: fresh.id_token ?? t.idToken, expiresAt: Date.now() + fresh.expires_in * 1000 }
    // The new id_token carries the roles as they are now: someone who lost the approver role stops being one within minutes.
    if (fresh.id_token) {
      const claims = await verifyIdToken(fresh.id_token, { issuer: ISSUER, clientId: CLIENT_ID, accessToken: fresh.access_token, getKey: provider.getKey })
      if (claims.sub === session.user.sub) session.user.roles = rolesOf(claims)
    }
  }
  return session.tokens.access
}

/** What every page needs to draw the frame. Messages are taken (shown once). */
function contextOf(req, session, active) {
  const user = signedIn(session) ? session.user : null
  const approver = !!user && isApprover(user.roles, APPROVER_ROLES)
  return {
    theme: themeOf(cookieOf(req, THEME_COOKIE)), csrf: session.csrf, user, path: new URL(req.url, BASE).pathname, active, isApprover: approver,
    waiting: approver ? store.waiting(user.sub).length : 0, toasts: session.toasts.splice(0), appName: 'Sample money app', coreName: CORE_NAME,
  }
}

const redirect = (res, to) => res.writeHead(303, { location: to }).end()
const json = (res, body, status = 200) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
const html = (res, body, status = 200) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body)
const show = (req, res, session, view, data, active, status = 200) => html(res, render(view, data, contextOf(req, session, active)), status)

// ---- doing the thing, after the person is verified ----------------------------------------------------------------

/** Best effort: a message that does not go through must never undo the money. */
async function tell(session, to, title, body) {
  try {
    await core.notify(await accessToken(session), { to, title, body })
  } catch (error) {
    console.warn(`notification not sent: ${error.message}`)
  }
}

async function execute(session, action) {
  const me = session.user
  if (action.type === 'send') {
    const { transfer, replayed } = store.send({ sender: me.sub, recipient: action.recipient, amount: action.amount, note: action.note, key: action.key })
    const money = formatMinor(transfer.amount)
    if (!replayed && transfer.status === 'sent') {
      await tell(session, me.sub, `You sent ${money}`, `To ${transfer.recipientName}.`)
      await tell(session, transfer.recipient, `You received ${money}`, `From ${transfer.senderName}.`)
    } else if (!replayed) {
      await tell(session, me.sub, `${money} is waiting for approval`, `To ${transfer.recipientName}. The money is on hold until someone approves it.`)
      for (const sub of store.approvers(APPROVER_ROLES, me.sub)) await tell(session, sub, `Approval needed: ${money}`, `From ${transfer.senderName} to ${transfer.recipientName}. Open the sample app to approve or reject it.`)
    }
    return transfer.status === 'waiting'
      ? toast(session, 'info', 'Waiting for approval', `${money} to ${transfer.recipientName} is on hold until someone approves it.`)
      : toast(session, 'success', `Sent ${money}`, `To ${transfer.recipientName}.`)
  }
  const transfer = store.decide(action.id, { by: me.sub, approve: action.approve, reason: action.reason })
  const money = formatMinor(transfer.amount)
  await tell(session, transfer.sender, `Your ${money} transfer was ${action.approve ? 'approved' : 'rejected'}`, action.approve ? `${me.name} approved it.` : `${me.name} gave this reason: ${action.reason}. The money is back in your balance.`)
  if (action.approve) await tell(session, transfer.recipient, `You received ${money}`, `From ${transfer.senderName}.`)
  toast(session, 'success', action.approve ? 'Approved' : 'Rejected', `${money} from ${transfer.senderName} to ${transfer.recipientName}.`)
}

// ---- "confirm it is you": the core's step-up, with this app's token ---------------------------------------------

/** Where to go when it is done: the approvals page for a decision, the home page otherwise. */
const backTo = (action) => (action.type === 'decide' ? '/approvals' : '/')

/** Asks the core for a check ("confirm it is you") and sends the person to /verify. */
async function verifyThen(session, action, summary) {
  const started = await core.start(await accessToken(session))
  // The core answers without a check when the person has nothing to verify with, or the organization switched the
  // check off. Money must not move on that: for an action like this one, "no check" is a refusal, not a pass.
  if (!started.mfaToken) {
    throw new AppError('no_check', `Money is only moved after "confirm it is you", but ${CORE_NAME} did not ask for a check. Add a way to verify in your profile (an authenticator app, a phone or an email), or ask an administrator to require verification for sensitive actions in Settings > Security.`)
  }
  session.verify = { action, summary, mfaToken: started.mfaToken, methods: started.methods.filter((m) => KNOWN_METHODS.includes(m.type)), current: null, number: null, expiresAt: null, codeSentTo: null, resendAt: null, problem: null }
  return '/verify'
}

/** 'pending', 'approved' or a refusal ('denied', 'blocked', 'expired'). Asks the core until it answers, then remembers. */
async function answerOf(session, v) {
  if (v.answer) return v.answer
  const { status } = await core.approveStatus(await accessToken(session), v.mfaToken)
  if (status !== 'pending') v.answer = status
  return status
}

const wanted = (v, type) => v?.methods.some((m) => m.type === type)

// ---- routes -------------------------------------------------------------------------------------------------------

async function form(req) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (raw.length > 10_000) throw new AppError('big', 'That request is too large.')
  return new URLSearchParams(raw)
}

const routes = {
  'GET /'(req, res, session) {
    if (!signedIn(session)) return show(req, res, session, 'landing', {}, 'home')
    const me = session.user
    show(req, res, session, 'home', { me, balance: store.balance(me.sub), onHold: store.onHold(me.sub), people: store.people(me.sub), history: store.history(me.sub), key: randomToken(), limit: APPROVAL_ABOVE }, 'home')
  },

  // Sign in: the browser leaves for the provider with a state, a nonce and a PKCE challenge that only this server knows.
  async 'GET /login'(req, res, session) {
    if (!CLIENT_SECRET) throw new ProviderError('missing_secret', 'CLIENT_SECRET is empty')
    const { verifier, challenge } = pkce()
    session.oidc = { verifier, state: randomToken(), nonce: randomToken() }
    const meta = await provider.discover()
    redirect(res, authorizationUrl(meta, { clientId: CLIENT_ID, redirectUri: REDIRECT_URI, scope: SCOPE, state: session.oidc.state, nonce: session.oidc.nonce, challenge }))
  },

  async 'GET /callback'(req, res, old, url) {
    const expected = old.oidc
    delete old.oidc
    const code = checkCallback(url.searchParams, { state: expected?.state, issuer: ISSUER })
    const tokens = await provider.token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, code_verifier: expected.verifier }, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET })
    const claims = await verifyIdToken(tokens.id_token, { issuer: ISSUER, clientId: CLIENT_ID, nonce: expected.nonce, accessToken: tokens.access_token, getKey: provider.getKey })
    const session = renewSession(res, old)
    session.tokens = { access: tokens.access_token, refresh: tokens.refresh_token, idToken: tokens.id_token, expiresAt: Date.now() + tokens.expires_in * 1000 }
    session.user = { sub: claims.sub, name: claims.name ?? claims.email ?? 'Someone', email: claims.email, roles: rolesOf(claims) }
    store.rememberPerson(session.user)
    redirect(res, '/')
  },

  // Sign out: end this app's session at the provider (which also checks where it may send the browser back to).
  async 'POST /logout'(req, res, session) {
    const idToken = session.tokens?.idToken
    sessions.delete(session.id)
    const meta = await provider.discover()
    const url = new URL(meta.end_session_endpoint ?? `${ISSUER}/oauth2/logout`)
    if (idToken) url.searchParams.set('id_token_hint', idToken)
    url.searchParams.set('client_id', CLIENT_ID)
    url.searchParams.set('post_logout_redirect_uri', `${BASE}/`)
    url.searchParams.set('state', randomToken())
    redirect(res, url.toString())
  },

  // The theme is a cookie, so the server can write the right class on <html> and nothing flashes.
  'POST /theme'(req, res, session, url, body) {
    const theme = themeOf(body.get('theme'))
    res.setHeader('set-cookie', `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${SECURE}`)
    redirect(res, ['/', '/approvals'].includes(body.get('back')) ? body.get('back') : '/')
  },

  async 'POST /send'(req, res, session, url, body) {
    const amount = parseAmount(body.get('amount'))
    const recipient = store.person(body.get('recipient') ?? '')
    if (!amount.ok || !recipient) {
      toast(session, 'error', 'Check the form', !amount.ok ? amount.message : 'Choose who to send money to.')
      return redirect(res, '/')
    }
    const action = { type: 'send', recipient: recipient.sub, amount: amount.minor, note: (body.get('note') ?? '').trim().slice(0, 140), key: body.get('key') ?? '' }
    if (!/^[\w-]{16,64}$/.test(action.key)) throw new AppError('key', 'Reload the page and try again.')
    redirect(res, await verifyThen(session, action, sendSummary(amount.minor, recipient.name, formatMinor)))
  },

  'GET /approvals'(req, res, session) {
    if (!isApprover(session.user.roles, APPROVER_ROLES)) return show(req, res, session, 'message', { title: 'Not allowed', text: 'Your role cannot approve transfers here. Ask an administrator for the admin or manager role.', color: 'warning' }, 'approvals', 403)
    show(req, res, session, 'approvals', { waiting: store.waiting(session.user.sub) }, 'approvals')
  },

  async 'POST /decide'(req, res, session, url, body) {
    const transfer = store.transfer(body.get('id') ?? '')
    const approve = body.get('decision') === 'approve'
    const reason = (body.get('reason') ?? '').trim().slice(0, 200)
    if (!transfer || !canDecide(session.user, { sender: transfer.sender }, APPROVER_ROLES)) throw new AppError('forbidden', 'You cannot decide this transfer.')
    if (!approve && reason.length < 3) {
      toast(session, 'error', 'Add a reason', 'Write at least 3 characters. The sender will read it.')
      return redirect(res, '/approvals')
    }
    const action = { type: 'decide', id: transfer.id, approve, reason }
    // Rejecting only gives money back to its sender, so only approving asks for the check.
    if (approve) return redirect(res, await verifyThen(session, action, approveSummary(transfer.amount, transfer.senderName, transfer.recipientName, formatMinor)))
    await execute(session, action)
    redirect(res, '/approvals')
  },

  'GET /verify'(req, res, session, url) {
    const v = session.verify
    if (!v) return redirect(res, '/')
    const choice = url.searchParams.get('m')
    if (choice && wanted(v, choice)) v.current = choice
    show(req, res, session, 'verify', { verify: v }, null)
  },

  async 'POST /verify/approve'(req, res, session) {
    const v = session.verify
    if (!v || !wanted(v, 'approve')) return redirect(res, '/')
    const started = await core.approveStart(await accessToken(session), v.mfaToken, v.summary)
    Object.assign(v, { current: 'approve', number: started.number, expiresAt: Date.now() + started.expiresInSeconds * 1000, problem: null })
    redirect(res, '/verify')
  },

  // The waiting page asks this every two seconds (public/app.js). It only reports what the dashboard answered: nothing
  // is done here, because a GET must not move money. Finishing is POST /verify/finish, with the csrf token.
  async 'GET /verify/status'(req, res, session) {
    const v = session.verify
    if (!v) return json(res, { state: 'gone', to: '/' })
    json(res, { state: await answerOf(session, v) })
  },

  // The core hands the approval over once, so the answer is kept in the session until this runs the action.
  async 'POST /verify/finish'(req, res, session) {
    const v = session.verify
    if (!v) return redirect(res, '/')
    const state = await answerOf(session, v)
    if (state === 'pending') return redirect(res, '/verify')
    delete session.verify
    if (state === 'approved') {
      await execute(session, v.action)
    } else {
      toast(session, 'error', state === 'expired' ? 'Nobody answered in time' : 'The request was refused', state === 'expired' ? 'Try again when you can reach your other device.' : 'It was refused on your other device.')
    }
    redirect(res, backTo(v.action))
  },

  async 'POST /verify/send'(req, res, session, url, body) {
    const v = session.verify
    const method = body.get('method')
    if (!v || !wanted(v, method)) return redirect(res, '/verify')
    const sent = await core.challenge(await accessToken(session), v.mfaToken, method)
    Object.assign(v, { current: method, codeSentTo: method, resendAt: Date.now() + (sent.resendAfterSeconds ?? 30) * 1000, problem: null })
    redirect(res, '/verify')
  },

  async 'POST /verify/code'(req, res, session, url, body) {
    const v = session.verify
    const method = body.get('method')
    if (!v || !wanted(v, method)) return redirect(res, '/verify')
    try {
      await core.verify(await accessToken(session), v.mfaToken, method, (body.get('code') ?? '').trim())
    } catch (error) {
      if (!(error instanceof CoreError) || error.status >= 500) throw error
      v.problem = error.message // a wrong code: stay on the page and say so
      v.current = method
      return redirect(res, '/verify')
    }
    delete session.verify
    await execute(session, v.action)
    redirect(res, backTo(v.action))
  },

  'POST /verify/cancel'(req, res, session) {
    const back = session.verify ? backTo(session.verify.action) : '/'
    delete session.verify
    redirect(res, back)
  },
}

// ---- files, errors, the server ------------------------------------------------------------------------------------

const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const PUBLIC = join(here, 'public')
/** Files of public/, and the one shared module the browser also uses (lib/money.mjs, served as /money.mjs). */
function fileFor(pathname) {
  if (pathname === '/money.mjs') return join(here, 'lib', 'money.mjs')
  const file = normalize(join(PUBLIC, pathname))
  return file.startsWith(PUBLIC + sep) && existsSync(file) && extname(file) in TYPES && pathname !== '/' ? file : null
}

const endsSession = (error) => (error instanceof CoreError && error.status === 401) || (error instanceof ProviderError && error.code === 'invalid_grant')

function explain(error) {
  const help = signInHelp(error.code, { coreName: CORE_NAME, scope: SCOPE, redirectUri: REDIRECT_URI })
  if (help) return [400, ...help]
  if (error instanceof AppError) return [400, 'Could not do that', error.message]
  if (error instanceof CoreError) return [error.status === 401 ? 401 : 400, 'Could not do that', error.status === 429 ? 'Too many tries. Wait a moment.' : error.message]
  console.error(error)
  return [500, 'Something went wrong', 'Try again in a moment.']
}

const server = createServer(async (req, res) => {
  // Strict CSP: only this server's files, no inline script or style, the browser may only post back here. Browsers also
  // check where a form post is redirected to, and Sign out is a post that ends up at the core, so its address is listed.
  res.setHeader('content-security-policy', `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self' ${new URL(ISSUER).origin}; base-uri 'none'; frame-ancestors 'none'`)
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  const url = new URL(req.url ?? '/', BASE)
  const file = req.method === 'GET' ? fileFor(url.pathname) : null
  if (file) return res.writeHead(200, { 'content-type': `${TYPES[extname(file)]}${extname(file) === '.woff2' || extname(file) === '.svg' ? '' : '; charset=utf-8'}`, 'cache-control': 'no-cache' }).end(readFileSync(file))
  const key = `${req.method} ${url.pathname}`
  const session = sessionOf(req, res)
  const handler = routes[key]
  try {
    if (!handler) return show(req, res, session, 'message', { title: 'Page not found', text: 'There is nothing here.', color: 'info' }, null, 404)
    let body
    if (req.method === 'POST') {
      body = await form(req)
      if (body.get('csrf') !== session.csrf) throw new AppError('csrf', 'This page is out of date. Reload it and try again.')
    }
    if (!['GET /', 'GET /login', 'GET /callback', 'POST /theme'].includes(key) && !signedIn(session)) return redirect(res, '/')
    await handler(req, res, session, url, body)
  } catch (error) {
    if (endsSession(error) && signedIn(session)) {
      // The core ended this session (the app was disabled, a scope was taken away, the person signed out everywhere): sign in again.
      for (const key of ['tokens', 'user', 'verify']) delete session[key]
      toast(session, 'info', 'Please sign in again', `Your session with ${CORE_NAME} has ended.`)
      if (!res.headersSent) return redirect(res, '/')
    }
    const [status, title, text] = explain(error)
    if (!res.headersSent) show(req, res, session, 'message', { title, text, color: 'error' }, null, status)
  }
})

server.listen(PORT, () => console.log(`Sample app on ${BASE} (signing in through ${ISSUER}, calling ${API_URL})`))
