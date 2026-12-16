import { logServer, getWebLog } from '../utils/log-file'
import { getEnv } from '../utils/env'

// Unhandled server errors go to the log files (never to the console or the browser). The path has no query string.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('error', (error, context) => {
    const path = context?.event?.path?.split('?')[0]
    logServer('error', 'nitro', error.message || 'Unhandled server error', { error, ...(path ? { path } : {}) })
  })
  nitroApp.hooks.hook('close', async () => {
    await getWebLog(getEnv())?.flush(2_000)
  })
})
