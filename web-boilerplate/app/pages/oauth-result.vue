<script setup lang="ts">
definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Social sign-in' })

const route = useRoute()
const { enabled } = useSystemStatus()

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', facebook: 'Facebook' }

const provider = computed(() => PROVIDER_NAMES[String(route.query.provider)] ?? 'that provider')
const status = computed(() => String(route.query.status ?? 'error'))

const screens = computed(() => {
  const name = provider.value
  const table: Record<string, { title: string, icon: string, body: string, tone: 'info' | 'warning' | 'error' }> = {
    link_required: {
      title: 'An account with this email already exists',
      icon: 'i-lucide-link',
      tone: 'info',
      body: `For your safety we did not connect ${name} automatically. Sign in with your password first, then link ${name} from Profile and security.`
    },
    pending_approval: {
      title: 'Your account is waiting for approval',
      icon: 'i-lucide-hourglass',
      tone: 'info',
      body: 'We received your request. An administrator reviews new accounts, and you will get an email when yours is approved.'
    },
    denied: {
      title: 'Sign-in was cancelled',
      icon: 'i-lucide-ban',
      tone: 'warning',
      body: `${name} did not share your details with us. You can try again or sign in another way.`
    },
    expired: {
      title: 'That sign-in took too long',
      icon: 'i-lucide-clock',
      tone: 'warning',
      body: 'The sign-in link expired or was already used. Start again from the sign-in page.'
    },
    unavailable: {
      title: `${name} sign-in is unavailable`,
      icon: 'i-lucide-triangle-alert',
      tone: 'warning',
      body: `${name} sign-in is switched off for now. Use your email and password instead.`
    },
    maintenance: {
      title: 'We are under maintenance',
      icon: 'i-lucide-wrench',
      tone: 'warning',
      body: 'Only administrators can sign in right now. Please try again later.'
    },
    error: {
      title: 'We could not sign you in',
      icon: 'i-lucide-circle-x',
      tone: 'error',
      body: 'Something went wrong. Please try again, or use your email and password.'
    }
  }
  return table[status.value] ?? table.error!
})
</script>

<template>
  <AuthCard :title="screens.title" :icon="screens.icon" wide>
    <UAlert
      :color="screens.tone"
      variant="subtle"
      :description="screens.body"
      role="status"
    />
    <UButton label="Back to sign in" to="/login" block />
    <UButton
      v-if="status === 'link_required' && enabled('auth.password-reset')"
      label="Forgot your password?"
      to="/forgot-password"
      variant="link"
      color="neutral"
      class="mx-auto"
    />
  </AuthCard>
</template>
