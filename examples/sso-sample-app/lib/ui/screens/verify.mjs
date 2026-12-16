import { appShell } from '../shell.mjs'
import { alert, button, esc, icon, input } from '../components.mjs'

// "Confirm it is you": the dashboard's step-up dialog (StepUpDialog + MfaVerifier) as a modal over the page.
// One way at a time, the other ways listed below it, a 6-box code input (public/app.js builds the boxes and
// handles paste; without JavaScript it is one field), a resend countdown, and the big number for approving on
// another device. Passkeys are not offered: they belong to the dashboard's own address.

const LABELS = { sms: 'SMS', email: 'Email', totp: 'Authenticator', inapp: 'Authenticator', backup: 'Backup codes', approve: 'Approve on another device' }
const ICONS = { sms: 'smartphone', email: 'mail', totp: 'shield-check', inapp: 'shield-check', backup: 'key-round', approve: 'monitor-smartphone' }
const HINTS = { sms: 'A code sent to your verified phone number', email: 'A code sent to your verified email', totp: 'A 6-digit code from your authenticator app', inapp: 'The 6-digit code shown in your dashboard', backup: 'One of your single-use backup codes', approve: 'Approve this on a device where you are already signed in' }
/** With both authenticators the core offers one entry, `{ type: 'totp', inApp: true }`, and takes either code in it. */
const hintOf = (m) => m.target ?? (m.type === 'totp' && m.inApp ? `${HINTS.totp}, or the one shown in your dashboard` : HINTS[m.type])
/** The ways to confirm this page knows how to show. Anything else the core offers (a passkey, a new kind) is not listed. */
export const KNOWN_METHODS = Object.keys(LABELS)
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function codeForm(m, v, now) {
  const needsSend = m.type === 'sms' || m.type === 'email'
  if (needsSend && v.codeSentTo !== m.type) {
    return `<form method="post" action="/verify/send" class="stack">__CSRF__<input type="hidden" name="method" value="${m.type}">${button({ label: 'Send code', variant: 'outline', block: true })}</form>`
  }
  const wait = Math.max(0, Math.ceil(((v.resendAt ?? 0) - now) / 1000))
  const control = m.type === 'backup'
    ? `<label class="label" for="code">Backup code</label>${input({ id: 'code', name: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true, autofocus: true })}`
    : `<div class="stack tight"><label class="sr-only" for="code">Verification code, 6 digits</label><div data-otp class="otp-host">${input({ id: 'code', name: 'code', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'one-time-code', maxlength: 8, required: true, autofocus: true, class: 'input otp-fallback', 'aria-invalid': v.problem ? 'true' : undefined })}</div></div>`
  return `<form method="post" action="/verify/code" class="stack" data-otp-form>__CSRF__<input type="hidden" name="method" value="${m.type}">${control}${button({ label: 'Confirm', block: true })}</form>
    ${needsSend ? `<form method="post" action="/verify/send" class="center">__CSRF__<input type="hidden" name="method" value="${m.type}">${button({ label: wait > 0 ? `Resend code in ${wait}s` : 'Resend code', variant: 'link', size: 'sm', disabled: wait > 0, 'data-resend': true, 'data-until': v.resendAt ? new Date(v.resendAt).toISOString() : undefined })}</form>` : ''}`
}

function approveView(v, now) {
  if (v.number === null) {
    return `<form method="post" action="/verify/approve" class="stack">__CSRF__<p class="muted">We ask your dashboard to confirm. Open it in another browser or tab where you are signed in.</p>${button({ label: 'Ask my other device', icon: 'monitor-smartphone', block: true })}</form>`
  }
  const left = Math.max(0, Math.ceil(((v.expiresAt ?? now) - now) / 1000))
  return `<div class="number-card" id="waiting"><p class="small muted">Pick this number on your other device:</p>
    <p class="number nums" data-testid="approve-number" aria-label="The number to pick is ${esc(v.number)}">${esc(v.number)}</p>
    <p class="row small muted" role="status" aria-live="polite"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Waiting for your answer · <span data-countdown="${esc(new Date(v.expiresAt ?? now).toISOString())}">${clock(left)}</span> left</span></p></div>
    <form method="post" action="/verify/finish" id="finish" class="center">__CSRF__${button({ label: 'I have answered', variant: 'outline', size: 'sm' })}</form>`
}

export function verify({ verify: v, now = Date.now() }, ctx) {
  const methods = v.methods.filter((m) => LABELS[m.type])
  const current = methods.find((m) => m.type === v.current) ?? methods[0]
  const others = methods.filter((m) => m !== current)
  const content = !current
    ? alert({ color: 'warning', title: 'Verification is temporarily unavailable', text: 'Every way to confirm is switched off or not offered here. Please try again later.' })
    : `<div class="stack loose">
      <div class="method"><span class="icon-box">${icon(ICONS[current.type])}</span><div><p class="strong hl">${LABELS[current.type]}</p><p class="muted" aria-live="polite">${esc(hintOf(current))}</p></div></div>
      ${v.problem ? alert({ color: 'warning', icon: 'circle-x', text: v.problem, role: 'alert' }) : ''}
      ${current.type === 'approve' ? approveView(v, now) : codeForm(current, v, now)}
      ${others.length ? `<section class="stack tight" aria-labelledby="other-ways"><h3 id="other-ways" class="muted">${current.type === 'approve' ? 'Not working? Use another way:' : 'Or use another way:'}</h3>${others.map((m) => `<a class="alt" href="/verify?m=${m.type}">${icon(ICONS[m.type])}<span class="grow"><span class="strong hl blk">${LABELS[m.type]}</span><span class="small muted truncate blk">${esc(hintOf(m))}</span></span>${icon('chevron-right', 's dimmed')}</a>`).join('')}</section>` : ''}
      </div>`
  const overlay = `<div class="overlay"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="step-title">
      <div class="modal-head"><h2 class="modal-title" id="step-title">Confirm it is you</h2><p class="modal-desc">Confirm it is you with one of your methods to continue.</p>
        <p class="what" id="step-what">${esc(v.summary)}</p></div>
      <div class="modal-body">${content}</div>
      <div class="modal-foot"><form method="post" action="/verify/cancel">__CSRF__${button({ label: 'Cancel', variant: 'outline' })}</form></div></div></div>`
  return appShell({ title: v.action.type === 'decide' ? 'Approvals' : 'Send money', body: '', overlay }, { ...ctx, active: v.action.type === 'decide' ? 'approvals' : 'home' })
}
