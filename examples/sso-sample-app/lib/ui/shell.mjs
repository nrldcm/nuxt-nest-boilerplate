// The frame around every page, like the dashboard's layouts/default.vue and layouts/auth.vue:
// a sidebar (brand, navigation, user menu) and a panel (navbar with the page title, then the content).
// Below 1024px the sidebar slides over the page: a plain #sidebar link opens it without JavaScript, and
// public/app.js adds focus handling and Esc. The theme is a cookie, so the server writes the right class
// on <html> and there is no flash.
import { button, countBadge, esc, icon, toasts } from './components.mjs'

export const THEMES = ['light', 'dark', 'system']
export const themeOf = (value) => (THEMES.includes(value) ? value : 'system')
const htmlClass = (theme) => (theme === 'system' ? '' : theme)

const initials = (name) => (String(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase()

const NAV = [
  { id: 'home', label: 'Send money', href: '/', icon: 'send' },
  { id: 'approvals', label: 'Approvals', href: '/approvals', icon: 'badge-check', approver: true },
]

function themeMenu(theme, back) {
  const item = (value, label, glyph) => `<button type="submit" class="menu-item" role="menuitemradio" aria-checked="${theme === value}" name="theme" value="${value}">${icon(glyph)}${label}${icon('check', 's tick')}</button>`
  return `<div class="menu-label" id="theme-label">Appearance</div><div role="group" aria-labelledby="theme-label">${item('light', 'Light', 'sun')}${item('dark', 'Dark', 'moon')}${item('system', 'System', 'monitor')}</div><input type="hidden" name="back" value="${esc(back)}">`
}

function userMenu({ user, theme, csrf, path, appName }) {
  return `<details class="user"><summary class="btn ghost block" aria-label="Account menu"><span class="avatar" aria-hidden="true">${esc(initials(user.name))}</span><span class="grow truncate left">${esc(user.name)}</span>${icon('chevrons-up-down', 'dimmed')}</summary>
    <div class="user-pop" role="menu">
      <div class="user-who"><p class="strong hl truncate">${esc(user.name)}</p>${user.email ? `<p class="small muted truncate">${esc(user.email)}</p>` : ''}<p class="row small">${user.roles.map((r) => `<span class="badge neutral">${esc(r.replace(/[_-]+/g, ' '))}</span>`).join('')}</p></div>
      <form method="post" action="/theme"><input type="hidden" name="csrf" value="${esc(csrf)}">${themeMenu(theme, path)}</form>
      <form method="post" action="/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="menu-item" role="menuitem" type="submit">${icon('log-out')}Sign out of ${esc(appName)}</button></form>
    </div></details>`
}

/** The signed-in frame. `ctx` = { theme, csrf, user, path, active, waiting, toasts, appName }. */
export function appShell({ title, body, overlay = '' }, ctx) {
  const nav = NAV.filter((n) => !n.approver || ctx.isApprover)
    .map((n) => `<a href="${n.href}" ${ctx.active === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)}<span class="truncate">${n.label}</span>${n.id === 'approvals' && ctx.waiting > 0 ? countBadge(ctx.waiting) : ''}</a>`).join('')
  return document({ title, theme: ctx.theme, body: `
<div class="app">
  <aside class="sidebar" id="sidebar" aria-label="Main">
    <div class="sidebar-head"><a class="brand" href="/">${brandMark()}<span class="brand-name truncate">${esc(ctx.appName)}</span></a><a class="btn ghost square sidebar-close" href="#" aria-label="Close menu">${icon('x')}</a></div>
    <div class="sidebar-body"><nav class="nav" aria-label="Pages">${nav}</nav></div>
    <div class="sidebar-foot">${userMenu(ctx)}</div>
  </aside>
  <a class="scrim" href="#" aria-hidden="true" tabindex="-1"></a>
  <div class="panel">
    <header class="navbar"><div class="left"><a class="btn ghost square menu-button" href="#sidebar" aria-label="Open menu" aria-controls="sidebar">${icon('menu')}</a><h1>${esc(title)}</h1></div></header>
    <main class="content" id="main"><div class="page">${body}</div></main>
  </div>
</div>${overlay}${toasts(ctx.toasts)}` })
}

/** The signed-out frame: one centered card on a faint background, with the theme button top right. */
export function authShell({ body }, ctx) {
  return document({ title: 'Sign in', theme: ctx.theme, body: `
<div class="auth"><form class="theme" method="post" action="/theme"><input type="hidden" name="csrf" value="${esc(ctx.csrf)}"><input type="hidden" name="back" value="/">
  ${button({ label: '', variant: 'ghost', square: true, icon: ctx.theme === 'dark' ? 'moon' : ctx.theme === 'light' ? 'sun' : 'sun-moon', name: 'theme', value: ctx.theme === 'dark' ? 'light' : ctx.theme === 'light' ? 'system' : 'dark', 'aria-label': `Appearance: ${ctx.theme}. Change it` })}</form>
  <div class="card"><div class="card-body stack loose">${body}</div></div></div>${toasts(ctx.toasts)}` })
}

export const brandMark = () => `<span class="brand-mark">${icon('shield-check', 's')}</span>`

function document({ title, theme, body }) {
  return `<!doctype html><html lang="en" class="${htmlClass(theme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(title)} · Sample money app</title>
<link rel="preload" href="/fonts/public-sans-latin.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/style.css"></head>
<body>${body}<script src="/app.js" type="module"></script></body></html>`
}
