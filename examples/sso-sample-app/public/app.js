// The only script of the app. Everything works without it; this adds what a script is good at:
// the slide-over menu's focus and Esc, a confirmation window before money moves, the live summary under the form,
// the 6-box code input (paste works), countdowns, polling for the answer on the other device, and closing messages.
import { formatMinor, parseAmount } from '/money.mjs'

// ---- the menu below 1024px ----
const sidebar = document.getElementById('sidebar')
const menuButton = document.querySelector('.menu-button')
const narrow = matchMedia('(max-width: 1023.98px)')
function closeMenu() {
  if (!sidebar?.classList.contains('open') && location.hash !== '#sidebar') return
  sidebar.classList.remove('open')
  if (location.hash === '#sidebar') history.replaceState(null, '', location.pathname + location.search)
  menuButton?.focus()
}
function openMenu() {
  sidebar.classList.add('open')
  sidebar.querySelector('a[href]:not(.brand):not(.sidebar-close), summary')?.focus()
}
if (sidebar && menuButton) {
  menuButton.addEventListener('click', (event) => { if (narrow.matches) { event.preventDefault(); openMenu() } })
  document.querySelector('.scrim')?.addEventListener('click', (event) => { event.preventDefault(); closeMenu() })
  sidebar.querySelector('.sidebar-close')?.addEventListener('click', (event) => { event.preventDefault(); closeMenu() })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && narrow.matches) closeMenu()
    if (event.key === 'Tab' && narrow.matches && sidebar.classList.contains('open')) {
      const items = [...sidebar.querySelectorAll('a[href], button, summary')].filter((el) => el.offsetParent !== null)
      const first = items[0], last = items.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
  })
  if (location.hash === '#sidebar' && narrow.matches) openMenu()
}

// ---- the user menu closes on Esc and on a click outside ----
const userMenu = document.querySelector('details.user')
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && userMenu?.open) { userMenu.open = false; userMenu.querySelector('summary').focus() } })
document.addEventListener('click', (event) => { if (userMenu?.open && !userMenu.contains(event.target)) userMenu.open = false })

// ---- messages ----
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('.toast').classList.add('gone'))

// ---- live summary under the send form ----
const send = document.getElementById('send')
const summary = document.getElementById('summary')
function summaryText() {
  const amount = send.elements.amount.value
  if (amount.trim() === '') return { text: '' }
  const parsed = parseAmount(amount)
  if (!parsed.ok) return { text: parsed.message, bad: true }
  const who = send.elements.recipient.selectedOptions[0]?.textContent ?? ''
  const over = parsed.minor > Number(send.dataset.limit)
  return { text: `You send ${formatMinor(parsed.minor)} to ${who}.`, extra: over ? 'This is more than the limit, so someone else has to approve it first. The money is on hold until then.' : '', minor: parsed.minor, who, over }
}
if (send && summary) {
  const update = () => {
    const s = summaryText()
    summary.replaceChildren()
    if (!s.text) return
    const box = document.createElement('div')
    box.className = 'box'
    const p = document.createElement('p')
    p.className = s.bad ? 'error-text' : 'hl'
    p.textContent = s.text
    box.append(p)
    if (s.extra) { const w = document.createElement('p'); w.className = 'warn-text small'; w.textContent = s.extra; box.append(w) }
    summary.append(box)
  }
  send.addEventListener('input', update)
}

// ---- a confirmation window before money moves (a native <dialog>) ----
const dialog = document.getElementById('confirm')
if (dialog) {
  let pending = null
  const ask = (form, submitter) => {
    if (form.id === 'send') {
      const s = summaryText()
      if (!s.minor) return false
      dialog.querySelector('#confirm-title').textContent = `Send ${formatMinor(s.minor)}?`
      dialog.querySelector('#confirm-text').textContent = `To ${s.who}.${s.over ? ' It needs a second person to approve it first.' : ''} Next, you confirm it is you.`
      dialog.querySelector('#confirm-ok').textContent = 'Continue'
      return true
    }
    const approve = submitter?.value === 'approve'
    if (!approve && form.elements.reason.value.trim().length < 3) return false
    dialog.querySelector('#confirm-title').textContent = approve ? 'Approve this transfer?' : 'Reject this transfer?'
    dialog.querySelector('#confirm-text').textContent = `${form.dataset.what}.${approve ? ' The money goes to the recipient. Next, you confirm it is you.' : ' The money goes back to the sender.'}`
    dialog.querySelector('#confirm-ok').textContent = approve ? 'Approve' : 'Reject'
    return true
  }
  for (const form of document.querySelectorAll('[data-confirm-form]')) {
    form.addEventListener('submit', (event) => {
      if (form.dataset.confirmed) return
      if (!ask(form, event.submitter)) return // the server checks and explains
      event.preventDefault()
      pending = { form, submitter: event.submitter }
      dialog.showModal()
    })
  }
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'ok' && pending) {
      pending.form.dataset.confirmed = '1'
      pending.form.requestSubmit(pending.submitter)
    } else pending?.submitter?.focus?.()
    dialog.returnValue = ''
    pending = null
  })
}

// ---- the 6-box code input ----
for (const host of document.querySelectorAll('[data-otp]')) {
  const field = host.querySelector('input')
  const form = field.form
  const digits = 6
  const group = document.createElement('div')
  group.className = `otp${field.getAttribute('aria-invalid') ? ' invalid' : ''}`
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'Verification code')
  const boxes = Array.from({ length: digits }, (_, i) => {
    const box = document.createElement('input')
    box.className = 'box'
    Object.assign(box, { type: 'text', inputMode: 'numeric', maxLength: digits, autocomplete: i === 0 ? 'one-time-code' : 'off' })
    box.pattern = '[0-9]*'
    box.setAttribute('aria-label', `Verification code, digit ${i + 1} of ${digits}`)
    group.append(box)
    return box
  })
  const value = () => boxes.map((b) => b.value).join('')
  const sync = () => { field.value = value() }
  const spread = (from, text) => {
    const clean = text.replace(/\D/g, '')
    if (!clean) return
    for (let i = 0; i < clean.length && from + i < digits; i += 1) boxes[from + i].value = clean[i]
    sync()
    const next = Math.min(from + clean.length, digits - 1)
    boxes[next].focus(); boxes[next].select()
    if (value().length === digits) form.requestSubmit()
  }
  boxes.forEach((box, i) => {
    box.addEventListener('input', () => { const text = box.value; box.value = ''; if (text) spread(i, text); else sync() })
    box.addEventListener('paste', (event) => { event.preventDefault(); spread(i, event.clipboardData.getData('text')) })
    box.addEventListener('focus', () => box.select())
    box.addEventListener('keydown', (event) => {
      if (event.key === 'Backspace' && !box.value && i > 0) { event.preventDefault(); boxes[i - 1].value = ''; boxes[i - 1].focus(); sync() }
      if (event.key === 'ArrowLeft' && i > 0) { event.preventDefault(); boxes[i - 1].focus() }
      if (event.key === 'ArrowRight' && i < digits - 1) { event.preventDefault(); boxes[i + 1].focus() }
    })
  })
  field.type = 'hidden'
  field.removeAttribute('required')
  field.removeAttribute('autofocus')
  field.classList.remove('input', 'otp-fallback')
  host.append(group)
  form.addEventListener('submit', (event) => { if (value().length < digits) { event.preventDefault(); (boxes.find((b) => !b.value) ?? boxes[0]).focus() } })
  boxes[0].focus()
}

// ---- countdowns: resend a code, and the time left for the answer ----
const left = (iso) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 1000))
const resend = document.querySelector('[data-resend]')
if (resend?.dataset.until) {
  const label = resend.querySelector('span')
  const tick = () => {
    const s = left(resend.dataset.until)
    label.textContent = s > 0 ? `Resend code in ${s}s` : 'Resend code'
    resend.disabled = s > 0
    if (s > 0) setTimeout(tick, 500)
  }
  tick()
}
const countdown = document.querySelector('[data-countdown]')
if (countdown) {
  const tick = () => {
    const s = left(countdown.dataset.countdown)
    countdown.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    if (s > 0) setTimeout(tick, 1000)
  }
  tick()
}

// ---- waiting for the other device: ask the server every 2 seconds ----
if (document.getElementById('waiting')) {
  const poll = async () => {
    try {
      const answer = await (await fetch('/verify/status', { headers: { accept: 'application/json' } })).json()
      if (answer.state === 'gone') return void (location.href = '/')
      // Answered (yes, no or too late): the server finishes it on a POST, so the same button works without JavaScript.
      if (answer.state !== 'pending') return void document.getElementById('finish').submit()
    } catch { /* a lost connection is not an answer: ask again */ }
    setTimeout(poll, 2000)
  }
  setTimeout(poll, 2000)
}
