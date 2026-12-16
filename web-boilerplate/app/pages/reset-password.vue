<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import { passwordIssues } from '#shared/validation/password'

definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Reset password' })

const rpc = useRpc()
const { enabled, message } = useSystemStatus()
const form = useFormErrors()
const { token, read } = useUrlToken()

const schema = z.object({
  password: z.string().superRefine((value, ctx) => {
    for (const issue of passwordIssues(value)) ctx.addIssue({ code: 'custom', message: `Password ${issue}` })
  }),
  confirm: z.string()
}).refine(value => value.password === value.confirm, { path: ['confirm'], message: 'Passwords do not match' })

const state = reactive({ password: '', confirm: '' })
const loading = ref(false)
const ready = ref(false)
const expired = ref(false)
const closed = ref(false)
const available = computed(() => enabled('auth.password-reset') && !closed.value)

onMounted(() => {
  read()
  ready.value = true
})

async function submit(_event?: FormSubmitEvent<z.output<typeof schema>>) {
  if (loading.value) return
  if (!token.value) return
  form.reset()
  loading.value = true
  try {
    await rpc.call('auth.resetPassword', { token: token.value, newPassword: state.password })
    await navigateTo({ path: '/login', query: { reason: 'reset' } })
  } catch (error) {
    const info = describeError(error)
    if (info.errorCode === 'feature_disabled') closed.value = true
    else if (info.errorCode === 'invalid_token') expired.value = true
    else {
      const fields = form.apply(info)
      if (fields.length > 0) form.fieldErrors.value = { password: info.fieldErrors.newPassword ?? '' }
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <AuthCard v-if="!available" title="Password reset is unavailable" icon="i-lucide-lock-keyhole">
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
    v-else-if="ready && (!token || expired)"
    title="This link is not valid anymore"
    description="Reset links work once and expire after 30 minutes."
    icon="i-lucide-link-2-off"
  >
    <UButton label="Get a new link" to="/forgot-password" block />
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
    title="Choose a new password"
    description="You will be signed out everywhere once it is changed."
    icon="i-lucide-key-round"
    wide
  >
    <UAlert
      v-if="form.formError.value"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-x"
      :description="form.formError.value"
      role="alert"
    />
    <UForm
      :schema="schema"
      :state="state"
      :validate-on="['input']"
      class="flex flex-col gap-4"
      @submit="submit"
    >
      <UFormField label="New password" name="password" :error="form.fieldErrors.value.password">
        <PasswordInput
          v-model="state.password"
          autocomplete="new-password"
          class="w-full"
          autofocus
        />
      </UFormField>
      <PasswordStrength :password="state.password" />
      <UFormField label="Confirm new password" name="confirm" :error="form.fieldErrors.value.confirm">
        <PasswordInput
          v-model="state.confirm"
          autocomplete="new-password"
          class="w-full"
        />
      </UFormField>
      <UButton
        type="submit"
        label="Change password"
        block
        :loading="loading"
        :disabled="!ready"
      />
    </UForm>
  </AuthCard>
</template>
