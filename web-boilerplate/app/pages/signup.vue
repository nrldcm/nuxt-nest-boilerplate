<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import { passwordIssues } from '#shared/validation/password'

definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Create an account' })

const rpc = useRpc()
const { enabled, message } = useSystemStatus()
const form = useFormErrors()
const human = useAuthTurnstile('signup')

const schema = z.object({
  firstName: z.string().trim().min(1, 'Enter your first name').max(100),
  lastName: z.string().trim().min(1, 'Enter your last name').max(100),
  email: z.email('Enter a valid email address'),
  phone: z.string().trim().regex(/^(\+[1-9]\d{7,14})?$/, 'Use international format, for example +639171234567').optional(),
  password: z.string().superRefine((value, ctx) => {
    for (const issue of passwordIssues(value)) ctx.addIssue({ code: 'custom', message: `Password ${issue}` })
  }),
  confirm: z.string()
}).refine(value => value.password === value.confirm, { path: ['confirm'], message: 'Passwords do not match' })

const state = reactive({ firstName: '', lastName: '', email: '', phone: '', password: '', confirm: '' })
const loading = ref(false)
const submitted = ref(false)
const closed = ref(false)

const available = computed(() => enabled('auth.signup') && !closed.value)
const personal = computed(() => [state.email.split('@')[0] ?? '', state.firstName, state.lastName])

async function submit(_event?: FormSubmitEvent<z.output<typeof schema>>) {
  if (loading.value) return
  if (human.pending.value) return
  form.reset()
  loading.value = true
  try {
    await rpc.call('auth.signup', {
      email: state.email,
      password: state.password,
      firstName: state.firstName,
      lastName: state.lastName,
      ...(state.phone.trim() ? { phone: state.phone.trim() } : {}),
      ...human.payload()
    })
    submitted.value = true
  } catch (error) {
    const info = describeError(error)
    if (info.errorCode === 'signup_disabled' || info.errorCode === 'feature_disabled') closed.value = true
    else form.apply(info)
  } finally {
    loading.value = false
    if (human.siteKey) human.renew()
  }
}
</script>

<template>
  <AuthCard
    v-if="submitted"
    title="Check your email"
    description="If we can create an account for that address, we sent you a link to confirm it."
    icon="i-lucide-mail-check"
    wide
  >
    <UAlert
      color="info"
      variant="subtle"
      icon="i-lucide-hourglass"
      title="What happens next"
      description="After you confirm your email, an administrator reviews your request. You will get an email when your account is approved. You cannot sign in until then."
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
    v-else-if="!available"
    title="Sign-up is temporarily unavailable"
    icon="i-lucide-user-lock"
  >
    <UAlert
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :description="message('auth.signup') ?? 'New accounts cannot be created right now. Please try again later or contact an administrator.'"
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
    title="Create your account"
    description="An administrator approves new accounts after you confirm your email."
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
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <UFormField
          label="First name"
          name="firstName"
          :error="form.fieldErrors.value.firstName"
          required
        >
          <UInput
            v-model="state.firstName"
            autocomplete="given-name"
            class="w-full"
            autofocus
          />
        </UFormField>
        <UFormField
          label="Last name"
          name="lastName"
          :error="form.fieldErrors.value.lastName"
          required
        >
          <UInput v-model="state.lastName" autocomplete="family-name" class="w-full" />
        </UFormField>
      </div>
      <UFormField
        label="Email"
        name="email"
        :error="form.fieldErrors.value.email"
        required
      >
        <UInput
          v-model="state.email"
          type="email"
          autocomplete="email"
          class="w-full"
        />
      </UFormField>
      <UFormField
        label="Mobile number"
        name="phone"
        :error="form.fieldErrors.value.phone"
        hint="Optional"
        help="Used for security codes after you verify it. Include the country code."
      >
        <UInput
          v-model="state.phone"
          type="tel"
          autocomplete="tel"
          placeholder="+639171234567"
          class="w-full"
        />
      </UFormField>
      <UFormField
        label="Password"
        name="password"
        :error="form.fieldErrors.value.password"
        required
      >
        <PasswordInput
          v-model="state.password"
          autocomplete="new-password"
          class="w-full"
        />
      </UFormField>
      <PasswordStrength :password="state.password" :personal="personal" />
      <UFormField
        label="Confirm password"
        name="confirm"
        :error="form.fieldErrors.value.confirm"
        required
      >
        <PasswordInput
          v-model="state.confirm"
          autocomplete="new-password"
          class="w-full"
        />
      </UFormField>
      <TurnstileWidget
        v-if="human.siteKey"
        :key="human.key.value"
        v-model="human.token.value"
        v-model:failed="human.failed.value"
        :site-key="human.siteKey"
        action="signup"
      />
      <UButton
        type="submit"
        label="Create account"
        block
        :loading="loading"
        :disabled="human.pending.value"
      />
    </UForm>
    <p class="text-center text-sm text-muted">
      Already have an account?
      <ULink to="/login">
        Sign in
      </ULink>
    </p>
  </AuthCard>
</template>
