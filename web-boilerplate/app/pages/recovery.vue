<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'

definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Account recovery' })

const rpc = useRpc()
const { enabled, message } = useSystemStatus()
const form = useFormErrors()
const human = useAuthTurnstile('recovery')

const pending = await rpc.call('auth.mfaPending').catch(() => null)
const hasLogin = pending?.kind === 'login'

const schema = z.object({ reason: z.string().trim().min(10, 'Please write at least 10 characters').max(1000) })
const state = reactive({ reason: '' })
const loading = ref(false)
const sent = ref(false)
const lapsed = ref(false)

async function submit(_event?: FormSubmitEvent<z.output<typeof schema>>) {
  if (loading.value) return
  if (human.pending.value) return
  form.reset()
  loading.value = true
  try {
    await rpc.call('auth.recoveryRequest', { reason: state.reason, ...human.payload() })
    sent.value = true
  } catch (error) {
    const info = describeError(error)
    if (info.errorCode === 'mfa_session_expired' || info.status === 401) lapsed.value = true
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
    title="Request sent"
    description="An administrator will review it. We will email you with the decision, so check your inbox."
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

  <AuthCard
    v-else-if="!enabled('auth.recovery')"
    title="Account recovery is unavailable"
    icon="i-lucide-life-buoy"
  >
    <UAlert
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :description="message('auth.recovery') ?? 'Account recovery is temporarily unavailable. Please contact an administrator.'"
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
    v-else-if="!hasLogin || lapsed"
    title="Start by signing in"
    description="To ask for recovery, first enter your email and password, then choose Lost access to all methods."
    icon="i-lucide-life-buoy"
  >
    <UButton label="Go to sign in" to="/login" block />
  </AuthCard>

  <AuthCard
    v-else
    title="Lost access to your methods?"
    description="Tell an administrator why you cannot verify. They will check and may reset your two-step verification."
    icon="i-lucide-life-buoy"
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
      <UFormField
        label="What happened?"
        name="reason"
        :error="form.fieldErrors.value.reason"
        help="For example: I lost my phone and my backup codes."
      >
        <UTextarea
          v-model="state.reason"
          :rows="4"
          :maxlength="1000"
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
        action="recovery"
      />
      <UButton
        type="submit"
        label="Send request"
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
