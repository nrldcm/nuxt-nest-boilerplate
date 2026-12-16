<script setup lang="ts">
definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Verify your email' })

const rpc = useRpc()
const { loggedIn } = useAuth()
const { read } = useUrlToken()

const phase = ref<'checking' | 'done' | 'invalid' | 'error'>('checking')
const detail = ref('')
const resending = ref(false)
const resent = ref(false)

onMounted(async () => {
  const token = read()
  if (!token) {
    phase.value = 'invalid'
    return
  }
  try {
    await rpc.call('auth.verifyEmail', { token })
    phase.value = 'done'
  } catch (error) {
    const info = describeError(error)
    phase.value = info.errorCode === 'invalid_token' || info.status === 400 || info.status === 404 ? 'invalid' : 'error'
    detail.value = info.message
  }
})

async function resend() {
  if (resending.value) return
  resending.value = true
  try {
    await rpc.call('auth.resendVerification')
    resent.value = true
  } catch (error) {
    detail.value = describeError(error).message
  } finally {
    resending.value = false
  }
}
</script>

<template>
  <AuthCard
    :title="phase === 'done' ? 'Email confirmed' : phase === 'checking' ? 'Confirming your email' : 'We could not confirm your email'"
    :icon="phase === 'done' ? 'i-lucide-mail-check' : phase === 'checking' ? 'i-lucide-loader' : 'i-lucide-mail-x'"
    wide
  >
    <div v-if="phase === 'checking'" class="flex flex-col items-center gap-3 py-2" role="status">
      <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-muted" />
      <p class="text-sm text-muted">
        One moment.
      </p>
    </div>

    <template v-else-if="phase === 'done'">
      <UAlert
        color="success"
        variant="subtle"
        icon="i-lucide-circle-check"
        title="Thank you"
        description="Your email is confirmed. An administrator will review your account next, and you will get an email once it is approved."
      />
      <UButton label="Go to sign in" to="/login" block />
    </template>

    <template v-else>
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="phase === 'invalid' ? 'This link is not valid anymore' : 'Something went wrong'"
        :description="phase === 'invalid' ? 'It may have expired or already been used. Links work once and last 24 hours.' : detail || 'Please try again in a moment.'"
        role="alert"
      />
      <UAlert
        v-if="resent"
        color="success"
        variant="subtle"
        icon="i-lucide-circle-check"
        description="A new link is on its way. Check your inbox."
      />
      <UButton
        v-if="loggedIn && !resent"
        label="Send me a new link"
        :loading="resending"
        block
        @click="resend"
      />
      <p v-else-if="!resent" class="text-center text-sm text-muted">
        Sign in to ask for a new link, or sign up again with the same email.
      </p>
      <UButton
        label="Back to sign in"
        to="/login"
        color="neutral"
        variant="outline"
        block
      />
    </template>
  </AuthCard>
</template>
