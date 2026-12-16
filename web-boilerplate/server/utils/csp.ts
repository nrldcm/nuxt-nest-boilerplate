export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com'

export interface CspOptions {
  production: boolean
  cookieSecure: boolean
  nonce: string
  turnstile: boolean
}

export function buildCsp(options: CspOptions): string {
  const cloudflare = options.turnstile ? [TURNSTILE_ORIGIN] : []
  const withCloudflare = (...sources: string[]) => [...sources, ...cloudflare].join(' ')

  const directives = options.production
    ? [
        'default-src \'self\'',
        `script-src ${withCloudflare('\'self\'', `'nonce-${options.nonce}'`)}`,
        'style-src \'self\' \'unsafe-inline\'',
        'img-src \'self\' data: blob:',
        'font-src \'self\' data:',
        `connect-src ${withCloudflare('\'self\'')}`,
        ...(options.turnstile ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
        'manifest-src \'self\'',
        'frame-ancestors \'none\'',
        'base-uri \'none\'',
        'form-action \'self\'',
        'object-src \'none\'',
        ...(options.cookieSecure ? ['upgrade-insecure-requests'] : [])
      ]
    : [
        'default-src \'self\'',
        `script-src ${withCloudflare('\'self\'', '\'unsafe-inline\'', '\'unsafe-eval\'')}`,
        'style-src \'self\' \'unsafe-inline\'',
        'img-src \'self\' data: blob:',
        'font-src \'self\' data:',
        `connect-src ${withCloudflare('\'self\'', 'ws:', 'wss:')}`,
        ...(options.turnstile ? [`frame-src ${TURNSTILE_ORIGIN}`] : []),
        'frame-ancestors \'none\'',
        'base-uri \'none\'',
        'object-src \'none\''
      ]
  return directives.join('; ')
}
