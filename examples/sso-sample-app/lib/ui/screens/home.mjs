import { appShell } from '../shell.mjs'
import { badge, button, emptyState, esc, field, icon, input } from '../components.mjs'
import { formatMinor } from '../../money.mjs'

const STATUS = { sent: ['Sent', 'success', 'circle-check'], waiting: ['Waiting for approval', 'warning', 'hourglass'], rejected: ['Rejected', 'error', 'circle-x'] }
const when = (iso) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })

function balance({ balance: amount, onHold, limit }) {
  return `<section class="stat" aria-labelledby="balance-title"><h2 id="balance-title" class="small muted">Your balance (play money)</h2>
    <p class="value nums" data-testid="balance">${formatMinor(amount)}</p>
    ${onHold ? `<p class="row muted small">${icon('hourglass', 's')}<span class="grow">${formatMinor(onHold)} is on hold until someone approves your transfer.</span></p>` : ''}
    <p class="small muted">Up to ${formatMinor(limit)} is sent at once. More needs a second person to approve it.</p></section>`
}

function sendForm({ people, key, limit }) {
  if (people.length === 0) return `<section class="card"><div class="card-body stack"><h2>Send money</h2>${emptyState({ icon: 'user', title: 'No one to send to yet', text: 'Ask someone to sign in to this app, then come back.' })}</div></section>`
  return `<section class="card" aria-labelledby="send-title"><div class="card-body"><form method="post" action="/send" id="send" class="stack" data-limit="${limit}" data-confirm-form>
    <h2 id="send-title">Send money</h2>__CSRF__<input type="hidden" name="key" value="${esc(key)}">
    ${field({ id: 'recipient', label: 'Send to', control: `<select class="input" id="recipient" name="recipient" required>${people.map((p) => `<option value="${esc(p.sub)}">${esc(p.name)}</option>`).join('')}</select>` })}
    ${field({ id: 'amount', label: 'Amount', help: 'The most you can send at once is ₱50,000.00.', control: `<div class="input-group"><span class="lead" aria-hidden="true">₱</span>${input({ id: 'amount', name: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', required: true, 'aria-describedby': 'amount-help' })}</div>` })}
    ${field({ id: 'note', label: 'Note', hint: 'Optional', control: input({ id: 'note', name: 'note', maxlength: 140, autocomplete: 'off', placeholder: 'What is it for?' }) })}
    <div class="summary" id="summary" aria-live="polite"></div>
    ${button({ label: 'Send money', icon: 'send', block: true })}</form></div></section>`
}

function history(items, me) {
  if (items.length === 0) return emptyState({ icon: 'send', title: 'No transfers yet', text: 'Money you send or receive shows up here.' })
  return `<ul class="list" data-testid="history">${items.map((t) => {
    const mine = t.sender === me.sub
    const [label, color, glyph] = STATUS[t.status]
    const sign = t.status !== 'sent' ? '' : mine ? '-' : '+'
    return `<li><span class="icon-box">${icon(mine ? 'arrow-up-right' : 'arrow-down-left', 's')}</span>
      <div class="main"><p class="strong hl truncate">${mine ? `Sent to ${esc(t.recipientName)}` : `Received from ${esc(t.senderName)}`}</p>
        <p class="small muted">${esc(when(t.createdAt))}${t.note ? ` · ${esc(t.note)}` : ''}</p>
        ${t.status === 'rejected' && t.reason ? `<p class="small error-text">Reason: ${esc(t.reason)}</p>` : ''}${t.status === 'waiting' && mine ? '<p class="small muted">On hold until someone else approves it.</p>' : ''}</div>
      <div class="side"><p class="strong hl nums">${sign}${formatMinor(t.amount)}</p>${badge(label, color, glyph)}</div></li>`
  }).join('')}</ul>`
}

export function home(data, ctx) {
  const body = `<p class="muted">A sample app with play money. Sending asks you to confirm it is you, and anything above the limit needs a second person to approve it.</p>
    <div class="grid two"><div class="stack">${balance(data)}${sendForm(data)}</div>
    <section class="stack tight" aria-labelledby="history-title"><h2 id="history-title" class="card-title">Your transfers</h2>${history(data.history, data.me)}</section></div>
    <dialog class="modal" id="confirm" aria-labelledby="confirm-title"><form method="dialog"><div class="modal-head"><h2 class="modal-title" id="confirm-title"></h2><p class="modal-desc" id="confirm-text"></p></div>
      <div class="modal-foot"><button class="btn outline" value="cancel">Cancel</button><button class="btn solid" value="ok" id="confirm-ok">Continue</button></div></form></dialog>`
  return appShell({ title: 'Send money', body }, ctx)
}
