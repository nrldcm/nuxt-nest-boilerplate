import { appShell } from '../shell.mjs'
import { button, emptyState, esc, input } from '../components.mjs'
import { formatMinor } from '../../money.mjs'

const when = (iso) => new Date(iso).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })

function waitingList(items) {
  if (items.length === 0) return emptyState({ icon: 'badge-check', title: 'Nothing is waiting', text: 'Transfers above the limit show up here, and you get a notification.' })
  return `<ul class="list" data-testid="approvals">${items.map((t) => {
    const what = `${formatMinor(t.amount)} from ${t.senderName} to ${t.recipientName}`
    return `<li><div class="main"><p class="strong hl">${esc(what)}</p><p class="small muted">Asked ${esc(when(t.createdAt))}${t.note ? ` · ${esc(t.note)}` : ''}</p></div>
      <form method="post" action="/decide" class="row decide" data-confirm-form data-what="${esc(what)}">__CSRF__<input type="hidden" name="id" value="${esc(t.id)}">
        <div class="grow">${input({ id: `reason-${t.id}`, name: 'reason', maxlength: 200, placeholder: 'Reason (needed to reject)', 'aria-label': `Reason to reject ${what}` })}</div>
        ${button({ label: 'Approve', icon: 'check', size: 'sm', name: 'decision', value: 'approve', 'aria-label': `Approve ${what}` })}
        ${button({ label: 'Reject', icon: 'x', size: 'sm', variant: 'subtle', color: 'error', name: 'decision', value: 'reject', 'aria-label': `Reject ${what}` })}</form></li>`
  }).join('')}</ul>`
}

export function approvals({ waiting }, ctx) {
  const body = `<p class="muted">Transfers above the limit wait here. You can decide the ones from other people, never your own.</p>
    <section class="stack tight" aria-labelledby="waiting-title"><h2 id="waiting-title" class="card-title">Waiting for approval</h2>${waitingList(waiting)}</section>
    <dialog class="modal" id="confirm" aria-labelledby="confirm-title"><form method="dialog"><div class="modal-head"><h2 class="modal-title" id="confirm-title"></h2><p class="modal-desc" id="confirm-text"></p></div>
      <div class="modal-foot"><button class="btn outline" value="cancel">Cancel</button><button class="btn solid" value="ok" id="confirm-ok">Continue</button></div></form></dialog>`
  return appShell({ title: 'Approvals', body }, ctx)
}
