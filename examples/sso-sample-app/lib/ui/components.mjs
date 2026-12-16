// Small building blocks, each one a function that returns an HTML string. They mirror the dashboard's components
// (UButton, UBadge, UAlert, UFormField, the empty state, toasts). Every value passes through esc().

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** A Lucide icon from /icons.svg (one local sprite file, see public/ICONS-LICENSE.txt). */
export const icon = (name, extra = '') => `<svg class="icon ${extra}" aria-hidden="true" focusable="false"><use href="/icons.svg#${name}"/></svg>`

const attrs = (map) => Object.entries(map).filter(([, v]) => v !== undefined && v !== false && v !== null).map(([k, v]) => (v === true ? k : `${k}="${esc(v)}"`)).join(' ')

/** variant: solid | subtle | outline | ghost | link. color: primary (default) | error. size: sm | md | lg. */
export function button({ label, variant = 'solid', color, size = 'md', icon: iconName, block, square, type = 'submit', ...rest }) {
  const classes = ['btn', variant, color === 'error' ? 'error' : '', size === 'md' ? '' : size, block ? 'block' : '', square ? 'square' : ''].filter(Boolean).join(' ')
  return `<button ${attrs({ type, class: classes, ...rest })}>${iconName ? icon(iconName) : ''}${label ? `<span class="truncate">${esc(label)}</span>` : ''}</button>`
}

export function linkButton({ label, href, variant = 'solid', size = 'md', icon: iconName, block, ...rest }) {
  const classes = ['btn', variant, size === 'md' ? '' : size, block ? 'block' : ''].filter(Boolean).join(' ')
  return `<a ${attrs({ href, class: classes, ...rest })}>${iconName ? icon(iconName) : ''}<span class="truncate">${esc(label)}</span></a>`
}

/** color: success | warning | error | neutral. Status is always an icon and words, never colour alone. */
export const badge = (label, color = 'neutral', iconName) => `<span class="badge ${color}">${iconName ? icon(iconName) : ''}${esc(label)}</span>`
export const countBadge = (n) => `<span class="badge neutral round nums" aria-label="${n} waiting">${n}</span>`

/** color: info | warning | error | success. `role="alert"` for problems the person has to notice. */
export function alert({ color = 'info', icon: iconName, title, text, role }) {
  const glyph = iconName ?? { info: 'info', warning: 'triangle-alert', error: 'circle-x', success: 'circle-check' }[color]
  return `<div class="alert ${color}" ${role ? `role="${role}"` : ''}>${icon(glyph)}<div class="grow">${title ? `<p class="alert-title">${esc(title)}</p>` : ''}${text ? `<p class="alert-text">${esc(text)}</p>` : ''}</div></div>`
}

export function emptyState({ icon: iconName, title, text }) {
  return `<div class="empty">${icon(iconName)}<p class="title">${esc(title)}</p>${text ? `<p class="small muted">${esc(text)}</p>` : ''}</div>`
}

/** A form field: a label above, hint and help in muted text, an error under it. `control` is the finished input HTML. */
export function field({ id, label, control, hint, help, error }) {
  return `<div class="field"><label for="${esc(id)}">${esc(label)}${hint ? ` <span class="hint">${esc(hint)}</span>` : ''}</label>${control}${help ? `<p class="help small" id="${esc(id)}-help">${esc(help)}</p>` : ''}${error ? `<p class="small error-text" role="alert" id="${esc(id)}-error">${esc(error)}</p>` : ''}</div>`
}

export const input = ({ id, name, ...rest }) => `<input ${attrs({ id, name, class: 'input', ...rest })}>`

/** Results shown after an action. The server renders them; CSS hides each after 9 seconds, and the close link works without JavaScript. */
export function toasts(items) {
  if (!items.length) return '<div class="toasts" aria-live="polite" aria-atomic="false"></div>'
  return `<div class="toasts" aria-live="polite" aria-atomic="false">${items.map((t) => `<div class="toast" role="${t.kind === 'error' ? 'alert' : 'status'}">${icon({ success: 'circle-check', error: 'circle-x', info: 'info' }[t.kind] ?? 'info', `l ${t.kind}`)}<div class="grow"><p class="toast-title">${esc(t.title)}</p>${t.text ? `<p class="toast-text">${esc(t.text)}</p>` : ''}</div><button type="button" class="btn ghost sm square close" data-close aria-label="Close message">${icon('x', 's')}</button></div>`).join('')}</div>`
}
