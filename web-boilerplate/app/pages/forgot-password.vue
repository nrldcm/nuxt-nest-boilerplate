<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'

definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Forgot password' })

const rpc = useRpc()
const { enabled, message } = useSystemStatus()
const form = useFormErrors()
const human = useAuthTurnstile('forgot')

const schema = z.object({ email: z.email('Enter a valid email address') })
const state = reactive({ email: '' })
const loading = ref(false)
const sent = ref(false)
const closed = ref(false)

const available = computed(() => enabled('auth.password-reset') && !closed.value)

async function submit(_event?: FormSubmitEvent<z.output<typeof schema>>) {
  if (loading.value) return
  if (human.pending.value) return
  form.reset()
  loading.value = true
  try {
    await rpc.call('auth.forgotPassword', { email: state.email, ...human.payload() })
    sent.value = true
  } catch (error) {
    const info = describeError(error)
    if (info.errorCode === 'feature_disabled') closed.value = true
    else form.apply(info)
  } finally {
    loading.value = false
    if (human.siteKey) human.renew()
  }
}
</script>

<template>
  <AuthCard
    v-if="sent"
    title="Check your email"
    description="If an account exists for that address, we sent a link to reset the password. It works once and expires in 30 minutes."
    icon="i-lucide-mail-check"
    wide
  >
    <UButton
      label="Back to sign in"
      to="/login"
      color="neutral"
      variant="outline"
      block
    />
  </AuthCard>

  <AuthCard v-else-if="!available" title="Password reset is unavailable" icon="i-lucide-lock-keyhole">
    <UAlert
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :description="message('auth.password-reset') ?? 'Password reset is temporarily unavailable. Please try again later.'"
    />
    <UButton
      label="Back to sign in"
      to="/login"
      color="neutral"
      variant="outline"
      block
    />
  </AuthCard>

  <AuthCard
    v-else
    title="Forgot your password?"
    description="Enter your email and we will send you a link to choose a new one."
    icon="i-lucide-lock-keyhole"
  >
    <UAlert
      v-if="form.formError.value"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-x"
      :description="form.formError.value"
      role="alert"
    />
    <UAlert
      v-if="human.failed.value"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="Verification unavailable"
      description="The human check could not load. Check your connection and reload the page."
    />
    <UForm
      :schema="schema"
      :state="state"
      :validate-on="['input']"
      class="flex flex-col gap-4"
      @submit="submit"
    >
      <UFormField label="Email" name="email" :error="form.fieldErrors.value.email">
        <UInput
          v-model="state.email"
          type="email"
          autocomplete="email"
          class="w-full"
          autofocus
        />
      </UFormField>
      <TurnstileWidget
        v-if="human.siteKey"
        :key="human.key.value"
        v-model="human.token.value"
        v-model:failed="human.failed.value"
        :site-key="human.siteKey"
        action="forgot"
      />
      <UButton
        type="submit"
        label="Send reset link"
        block
        :loading="loading"
        :disabled="human.pending.value"
      />
    </UForm>
    <UButton
      label="Back to sign in"
      to="/login"
      variant="link"
      color="neutral"
      class="mx-auto"
    />
  </AuthCard>
</template>
