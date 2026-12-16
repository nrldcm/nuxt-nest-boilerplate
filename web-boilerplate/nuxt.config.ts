import { readFileSync } from 'node:fs'

/** The version of the web app, read once when it is built. It is what the "What's new" label shows. */
const appVersion = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version

export default defineNuxtConfig({
  modules: [
    '@nuxt/eslint',
    '@nuxt/ui',
    '@vueuse/nuxt'
  ],

  $production: {
    vite: {
      build: {
        rolldownOptions: {
          output: {
            minify: { compress: { dropConsole: true, dropDebugger: true } }
          }
        }
      }
    }
  },

  ssr: true,

  devtools: {
    enabled: false
  },

  app: {
    head: {
      title: 'Console'
    }
  },

  css: ['~/assets/css/main.css'],

  ui: {
    eslint: {
      rules: {
        'no-unknown-classes': 'error',
        'no-conflicting-classes': 'error',
        'no-palette-colors': 'error'
      }
    }
  },

  runtimeConfig: {
    apiBaseUrl: '',
    sessionPassword: '',
    sessionCookieSecure: '',
    sessionMaxAgeSeconds: '',
    appOrigins: '',
    apiResponseEncryption: 'required',
    responseKeyRotationSeconds: '300',
    rpcKeyRotationSeconds: '600',
    upstreamTimeoutMs: '',
    refreshGraceSeconds: '',
    forwardClientIp: '',
    trustProxy: '',
    rateLimitPerMinute: '',
    loginRateLimitPerMinute: '',
    logFileEnabled: '',
    logDir: '',
    logFileMaxMb: '',
    logFileRetentionDays: '',
    logFileMaxTotalMb: '',
    logTimeZone: '',
    apiSigningKeyId: '',
    apiSigningKey: '',
    turnstileSecretKey: '',
    turnstileExpectedHostname: '',
    turnstileExpectedAction: '',
    public: {
      appVersion,
      turnstileSiteKey: ''
    }
  },

  sourcemap: {
    client: false,
    server: false
  },

  devServer: {
    port: 3001,
    host: 'localhost'
  },

  experimental: {
    payloadExtraction: false
  },

  compatibilityDate: '2026-06-30',

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  },

  icon: {
    fallbackToApi: 'server-only',
    clientBundle: {
      scan: true,
      icons: [
        'lucide:arrow-down-wide-narrow',
        'lucide:arrow-up-narrow-wide',
        'lucide:arrow-up-down',
        'lucide:circle-check',
        'lucide:circle-x',
        'lucide:triangle-alert',
        'lucide:info'
      ]
    },
    serverBundle: 'local'
  }
})
