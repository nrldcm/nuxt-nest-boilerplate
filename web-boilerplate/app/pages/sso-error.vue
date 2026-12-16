<script setup lang="ts">
definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Sign-in problem', robots: 'noindex' })

const route = useRoute()

/** Problems with an app's sign-in request that are shown here instead of being sent back to the app. */
const screens: Record<string, { title: string, icon: string, body: string }> = {
  invalid_request: {
    title: 'This sign-in link is not valid',
    icon: 'i-lucide-link-2-off',
    body: 'The app that sent you here made a request we cannot accept, or it is not registered. Go back to the app and try again, or contact its administrator.'
  },
  invalid_redirect_uri: {
    title: 'This app is not set up correctly',
    icon: 'i-lucide-shield-alert',
    body: 'For your safety we did not send you back to the app, because the address it asked for is not registered. Contact the app\'s administrator.'
  },
  expired: {
    title: 'That sign-in took too long',
    icon: 'i-lucide-clock',
    body: 'Go back to the app and start signing in again.'
  },
  busy: {
    title: 'Too many attempts',
    icon: 'i-lucide-timer',
    body: 'Wait a minute, then go back to the app and try again.'
  },
  error: {
    title: 'We could not sign you in to the app',
    icon: 'i-lucide-circle-x',
    body: 'Something went wrong. Go back to the app and try again.'
  }
}

const screen = computed(() => screens[String(route.query.reason)] ?? screens.error!)
</script>

<template>
  <AuthCard :title="screen.title" :icon="screen.icon" wide>
    <UAlert
      color="warning"
      variant="subtle"
      :description="screen.body"
      role="status"
    />
    <UButton label="Go to sign in" to="/login" block />
  </AuthCard>
</template>
