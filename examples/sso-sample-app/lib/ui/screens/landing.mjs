import { authShell } from '../shell.mjs'
import { esc, icon, linkButton } from '../components.mjs'

/** Signed out: like the dashboard's sign-in card, with one button that goes to the core's single sign-on. */
export function landing(_data, ctx) {
  return authShell({
    body: `<div class="auth-head"><span class="auth-mark">${icon('shield-check', 'l')}</span><h1>Sample money app</h1><p class="small muted">Send play money. You sign in with your ${esc(ctx.coreName)} account.</p></div>
      ${linkButton({ label: `Sign in with ${ctx.coreName}`, href: '/login', block: true, size: 'lg' })}
      <p class="small muted center">This app never sees your password. ${esc(ctx.coreName)} asks you to confirm it is you before money moves.</p>`,
  }, ctx)
}
