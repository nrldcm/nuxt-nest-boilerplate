import { appShell, authShell } from '../shell.mjs'
import { alert, linkButton } from '../components.mjs'

/** An error or "not allowed" page, inside the shell when someone is signed in (like the dashboard's error page). */
export function message({ title, text, color = 'error', status }, ctx) {
  const body = `${alert({ color, title, text, role: 'alert' })}<div class="row">${linkButton({ label: ctx.user ? 'Back to Send money' : 'Back', href: '/', variant: 'outline' })}</div>`
  return ctx.user ? appShell({ title, body }, ctx) : authShell({ body }, ctx)
}
