import { test } from 'node:test'
import assert from 'node:assert/strict'
import { render } from '../lib/ui/index.mjs'
import { themeOf } from '../lib/ui/shell.mjs'

const user = { sub: 'u1', name: '<b>Ana</b> Santos', email: 'ana@example.test', roles: ['admin'] }
const ctx = (extra = {}) => ({ theme: 'system', csrf: 'CSRF-1', user, path: '/', active: 'home', isApprover: true, waiting: 2, toasts: [], appName: 'Sample money app', coreName: 'Console', ...extra })
const evil = '<script>alert(1)</script>'
const transfer = { id: 't1', sender: 'u2', recipient: 'u1', senderName: evil, recipientName: 'Ana', amount: 750_000, note: evil, status: 'waiting', reason: null, createdAt: '2026-12-15T01:00:00.000Z' }
const home = { me: user, balance: 1_000_000, onHold: 0, people: [{ sub: 'u2', name: evil }], history: [transfer, { ...transfer, id: 't2', status: 'rejected', reason: evil }], key: 'k'.repeat(20), limit: 500_000 }

test('the signed-out page is one sign-in card with a single button to the core', () => {
  const html = render('landing', {}, ctx({ user: null }))
  assert.match(html, /Sign in with Console/)
  assert.equal(html.match(/<a [^>]*href="\/login"/g).length, 1)
  assert.doesNotMatch(html, /class="sidebar/)
})

test('the signed-in frame has the sidebar, the navbar title, the user menu and a waiting count for approvers', () => {
  const html = render('home', home, ctx())
  assert.match(html, /<aside class="sidebar" id="sidebar"/)
  assert.match(html, /<h1>Send money<\/h1>/)
  assert.match(html, /aria-current="page"[^>]*>[\s\S]*?Send money/)
  assert.match(html, /aria-label="2 waiting"/)
  assert.match(html, /Sign out of Sample money app/)
  assert.match(html, /name="theme" value="dark"/)
  assert.doesNotMatch(render('home', home, ctx({ isApprover: false, waiting: 0 })), /Approvals/)
})

test('the theme comes from the cookie and is written on <html>, so there is no flash', () => {
  assert.match(render('home', home, ctx({ theme: 'dark' })), /<html lang="en" class="dark">/)
  assert.match(render('home', home, ctx({ theme: 'light' })), /<html lang="en" class="light">/)
  assert.match(render('home', home, ctx({ theme: 'system' })), /<html lang="en" class="">/)
  assert.equal(themeOf('dark'), 'dark')
  assert.equal(themeOf('purple'), 'system')
  assert.equal(themeOf(undefined), 'system')
})

test('the home page shows the balance and history, and escapes every name, note and reason', () => {
  const html = render('home', home, ctx())
  assert.match(html, /₱10,000\.00/)
  assert.match(html, /Waiting for approval/)
  assert.match(html, /Rejected/)
  assert.doesNotMatch(html, /<script>alert/)
  assert.doesNotMatch(html, /<b>Ana<\/b>/)
  assert.doesNotMatch(html, /__CSRF__/)
  assert.equal(html.match(/name="csrf" value="CSRF-1"/g).length >= 3, true)
})

test('empty states have an icon, a title and a hint', () => {
  const html = render('home', { ...home, people: [], history: [] }, ctx())
  assert.match(html, /No transfers yet/)
  assert.match(html, /No one to send to yet/)
  assert.match(html, /class="empty"/)
})

test('the approvals page has an approve and a reject button per waiting transfer, named for the transfer', () => {
  const html = render('approvals', { waiting: [transfer] }, ctx({ active: 'approvals' }))
  assert.match(html, /value="approve"/)
  assert.match(html, /value="reject"/)
  assert.match(html, /aria-label="Approve ₱7,500\.00 from &lt;script&gt;/)
  assert.match(render('approvals', { waiting: [] }, ctx({ active: 'approvals' })), /Nothing is waiting/)
})

test('messages show as toasts, and errors are announced as alerts', () => {
  const html = render('home', home, ctx({ toasts: [{ kind: 'success', title: 'Sent ₱1,500.00', text: 'To Maria.' }, { kind: 'error', title: 'Check the form', text: evil }] }))
  assert.match(html, /role="status"[^>]*>[\s\S]*?Sent ₱1,500\.00/)
  assert.match(html, /role="alert"[^>]*>[\s\S]*?Check the form/)
  assert.doesNotMatch(html, /<script>alert/)
})

test('"Confirm it is you" shows one way at a time, the others below it, and no passkey', () => {
  const verify = { action: { type: 'send' }, summary: 'Send ₱1,500.00 to Maria', methods: [{ type: 'approve' }, { type: 'sms', target: '+63•••••21' }, { type: 'totp' }, { type: 'passkey' }], current: null, number: null, expiresAt: null, codeSentTo: null, resendAt: null, problem: null }
  const first = render('verify', { verify }, ctx())
  assert.match(first, /Confirm it is you/)
  assert.match(first, /Send ₱1,500\.00 to Maria/)
  assert.match(first, /Ask my other device/)
  assert.match(first, /href="\/verify\?m=sms"/)
  assert.match(first, /href="\/verify\?m=totp"/)
  assert.doesNotMatch(first, /passkey/i)

  const sms = render('verify', { verify: { ...verify, current: 'sms' } }, ctx())
  assert.match(sms, /Send code/) // a code is sent first, then asked for
  const code = render('verify', { verify: { ...verify, current: 'sms', codeSentTo: 'sms', resendAt: Date.now() + 20_000 } }, ctx())
  assert.match(code, /data-otp/)
  assert.match(code, /autocomplete="one-time-code"/)
  assert.match(code, /Resend code in \d+s/)
  assert.match(code, /disabled/)

  const waiting = render('verify', { verify: { ...verify, current: 'approve', number: 47, expiresAt: Date.now() + 90_000 } }, ctx())
  assert.match(waiting, /data-testid="approve-number"[^>]*>47</)
  assert.match(waiting, /Pick this number on your other device/)
  assert.match(waiting, /action="\/verify\/finish"/)
  assert.doesNotMatch(waiting, /http-equiv/)
  const wrong = render('verify', { verify: { ...verify, current: 'totp', problem: 'That code is not right.' } }, ctx())
  assert.match(wrong, /role="alert"[\s\S]*That code is not right/)
})

test('no page has an inline script, an inline style or an outside address', () => {
  for (const html of [render('landing', {}, ctx({ user: null })), render('home', home, ctx()), render('approvals', { waiting: [transfer] }, ctx()), render('message', { title: 'Oops', text: 'x' }, ctx())]) {
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/)
    assert.doesNotMatch(html, /\sstyle="/)
    assert.doesNotMatch(html, /\son[a-z]+="/i)
    assert.doesNotMatch(html, /(?:src|href)="https?:\/\//)
  }
})

test('the in-app authenticator is a typed code like the authenticator app, and unknown ways are not listed', () => {
  const verify = { action: { type: 'send' }, summary: 's', methods: [{ type: 'inapp' }, { type: 'totp' }, { type: 'passkey' }, { type: 'hologram' }], current: 'inapp', number: null, expiresAt: null, codeSentTo: null, resendAt: null, problem: null }
  const html = render('verify', { verify }, ctx())
  assert.match(html, /Authenticator/)
  assert.match(html, /name="method" value="inapp"/)
  assert.doesNotMatch(html, /Send code/)
  assert.doesNotMatch(html, /hologram|passkey/i)
})
