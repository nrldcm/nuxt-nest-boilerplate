// The pages of the app. `render(view, data, ctx)` returns a whole HTML document.
//   ctx = { theme, csrf, user, path, active, isApprover, waiting, toasts, appName, coreName }
import { esc } from './components.mjs'
import { approvals } from './screens/approvals.mjs'
import { home } from './screens/home.mjs'
import { landing } from './screens/landing.mjs'
import { message } from './screens/message.mjs'
import { verify } from './screens/verify.mjs'

const views = { landing, home, approvals, verify, message }

export function render(view, data, ctx) {
  // Forms inside the screens say __CSRF__ where the hidden token goes, so each screen stays free of the session.
  return views[view](data, ctx).replaceAll('__CSRF__', `<input type="hidden" name="csrf" value="${esc(ctx.csrf)}">`)
}
