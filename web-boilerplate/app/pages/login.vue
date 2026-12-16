<script setup lang="ts">
import * as z from 'zod'
import type { FormSubmitEvent } from '@nuxt/ui'
import type { LoginResult, MfaMethodOption } from '#shared/types/identity-spec'
import type { Me } from '#shared/types/api'

definePageMeta({ layout: 'auth', public: true })
useSeoMeta({ title: 'Sign in' })

const route = useRoute()
const rpc = useRpc()
const { me } = useAuth()
const { enabled, message, maintenance } = useSystemStatus()

const schema = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password')
})

const state = reactive({ email: '', password: '' })
const step = ref<'credentials' | 'mfa'>('credentials')
const methods = ref<MfaMethodOption[]>([])
const trustDays = ref(0)
const loading = ref(false)
const failure = ref('')
const verifier = ref(0)

const turnstileSiteKey = useRuntimeConfig().public.turnstileSiteKey as string
const turnstileToken = ref('')
const turnstileFailed = ref(false)
const widgetKey = ref(0)
const verificationPending = computed(() => Boolean(turnstileSiteKey) && !turnstileToken.value)

function renewChallenge() {
  turnstileToken.value = ''
  widgetKey.value += 1
}

const expired = computed(() => route.query.reason === 'expired')
const passwordChanged = computed(() => route.query.reason === 'password')
const passwordReset = computed(() => route.query.reason === 'reset')
const redirect = computed(() => safeRedirect(route.query.redirect))
const { data: social } = await useRpcData('auth.oauthProviders', {}, { key: 'oauth-providers' })
/** Nothing follows the form when sign-up and social sign-in are both off, so neither does the "or" line. */
const passwordEnabled = computed(() => enabled('auth.password'))
const passkeyOn = computed(() => enabled('auth.passkey'))
const hasAlternatives = computed(() => passkeyOn.value || hasSignInAlternatives(enabled('auth.signup'), social.value?.providers))

const passkeys = usePasskeys()
const passkeySupport = usePasskeySupport()
const passkeyBusy = ref(false)
let autofilling = false

if (route.query.step === 'mfa') {
  const pending = await rpc.call('auth.mfaPending').catch(() => null)
  if (pending?.kind === 'login') {
    methods.value = pending.methods
    trustDays.value = pending.trustDays
    step.value = 'mfa'
  }
}

async function submit(_event?: FormSubmitEvent<z.output<typeof schema>>) {
  if (loading.value) return
  if (verificationPending.value || !passwordEnabled.value) return
  failure.value = ''
  loading.value = true
  try {
    const result = await rpc.call('auth.login', {
      email: state.email,
      password: state.password,
      ...(turnstileSiteKey ? { turnstileToken: turnstileToken.value } : {})
    })
    if (result.status === 'authenticated') {
      await finish(result.me)
    } else {
      methods.value = result.methods
      trustDays.value = result.trustDays
      verifier.value += 1
      step.value = 'mfa'
    }
  } catch (error) {
    failure.value = describeError(error).message
  } finally {
    loading.value = false
    if (turnstileSiteKey) renewChallenge()
  }
}

/** What follows a passkey sign-in: signed in, or the second check when the device did not verify the person. */
async function passkeyDone(result: LoginResult) {
  if (result.status === 'authenticated') {
    await finish(result.me)
    return
  }
  methods.value = result.methods
  trustDays.value = result.trustDays
  verifier.value += 1
  step.value = 'mfa'
}

/** "Sign in with a passkey": nothing typed. The browser shows the passkeys of this device (or a phone, or a security key). */
async function signInWithPasskey() {
  if (passkeyBusy.value || loading.value) return
  failure.value = ''
  passkeyBusy.value = true
  try {
    await passkeySupport.check()
    if (!passkeySupport.supported.value) {
      failure.value = PASSKEYS_UNSUPPORTED
      return
    }
    await passkeyDone(await passkeys.signIn(false))
  } catch (error) {
    const message = passkeyFailureMessage(error, 'sign-in')
    if (message) failure.value = message
  } finally {
    passkeyBusy.value = false
    void startAutofill()
  }
}

/**
 * Where the browser supports it, the email field also offers the passkeys of this device (autofill): one tap, nothing typed.
 * It waits quietly in the background, and a prompt that is ignored or replaced by the button shows no error.
 */
async function startAutofill() {
  if (autofilling || !passkeyOn.value || !passkeySupport.autofill.value || step.value !== 'credentials' || !passwordEnabled.value) return
  autofilling = true
  try {
    await passkeyDone(await passkeys.signIn(true))
  } catch (error) {
    const message = passkeyFailureMessage(error, 'sign-in', { quiet: true })
    if (message) failure.value = message
  } finally {
    autofilling = false
  }
}

onMounted(async () => {
  await passkeySupport.check()
  void startAutofill()
})
onBeforeUnmount(() => passkeys.cancel())

async function finish(user: Me) {
  me.value = user
  state.password = ''
  await navigateTo(redirect.value, { external: isServerRoute(redirect.value) })
}

async function back() {
  await rpc.call('auth.mfaCancel').catch(() => undefined)
  step.value = 'credentials'
  state.password = ''
  failure.value = ''
  if (route.query.step) await navigateTo({ path: '/login', query: { ...route.query, step: undefined }, replace: true })
  if (turnstileSiteKey) renewChallenge()
  void startAutofill()
}

async function sessionLapsed() {
  await back()
  failure.value = 'That sign-in timed out. Enter your password to start again.'
}
</script>

<template>
  <AuthCard
    :title="step === 'credentials' ? 'Sign in to Console' : 'Two-step verification'"
    :description="step === 'credentials' ? 'Use your account email and password.' : 'Confirm it is you to finish signing in.'"
    :wide="step === 'mfa'"
  >
    <UAlert
      v-if="maintenance?.active && step === 'credentials'"
      color="warning"
      variant="subtle"
      icon="i-lucide-wrench"
      title="Under maintenance"
      :description="`${maintenance.message || 'We are making improvements.'} Only administrators can sign in right now.`"
    />
    <UAlert
      v-if="expired && step === 'credentials'"
      color="warning"
      variant="subtle"
      icon="i-lucide-clock"
      title="Your session expired"
      description="Sign in again to continue."
    />
    <UAlert
      v-if="passwordChanged && step === 'credentials'"
      color="success"
      variant="subtle"
      icon="i-lucide-circle-check"
      title="Password changed"
      description="Sign in with your new password."
    />
    <UAlert
      v-if="passwordReset && step === 'credentials'"
      color="success"
      variant="subtle"
      icon="i-lucide-circle-check"
      title="Password updated"
      description="Sign in with your new password."
    />
    <UAlert
      v-if="turnstileFailed"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="Verification unavailable"
      description="The human check could not load. Check your connection and reload the page."
    />
    <UAlert
      v-if="failure"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-x"
      :description="failure"
      role="alert"
    />

    <template v-if="step === 'credentials'">
      <UAlert
        v-if="!passwordEnabled"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        title="Password sign-in is unavailable"
        :description="message('auth.password') ?? 'Password sign-in is temporarily unavailable. Please try again later.'"
      />
      <UForm
        v-else
        :schema="schema"
        :state="state"
        :validate-on="['input']"
        class="flex flex-col gap-4"
        @submit="submit"
      >
        <UFormField label="Email" name="email">
          <UInput
            v-model="state.email"
            type="email"
            autocomplete="username webauthn"
            placeholder="you@example.com"
            class="w-full"
            autofocus
          />
        </UFormField>
        <UFormField label="Password" name="password">
          <PasswordInput
            v-model="state.password"
            autocomplete="current-password"
            class="w-full"
          />
          <template v-if="enabled('auth.password-reset')" #hint>
            <ULink to="/forgot-password" class="text-xs">
              Forgot password?
            </ULink>
          </template>
        </UFormField>
        <TurnstileWidget
          v-if="turnstileSiteKey"
          :key="widgetKey"
          v-model="turnstileToken"
          v-model:failed="turnstileFailed"
          :site-key="turnstileSiteKey"
          action="login"
        />
        <UButton
          type="submit"
          label="Sign in"
          block
          :loading="loading"
          :disabled="verificationPending"
        />
      </UForm>

      <USeparator v-if="hasAlternatives" label="or" />
      <UButton
        v-if="passkeyOn"
        label="Sign in with a passkey"
        icon="i-lucide-fingerprint"
        color="neutral"
        variant="outline"
        block
        :loading="passkeyBusy"
        data-testid="passkey-sign-in"
        @click="signInWithPasskey"
      />
      <SocialButtons :redirect="redirect === '/' ? undefined : redirect" @failed="failure = $event" />

      <p v-if="enabled('auth.signup')" class="text-center text-sm text-muted">
        New here?
        <ULink to="/signup">
          Create an account
        </ULink>
      </p>
    </template>

    <MfaVerifier
      v-else
      :key="verifier"
      :methods="methods"
      :trust-days="trustDays"
      kind="login"
      @authenticated="finish"
      @expired="sessionLapsed"
      @cancel="back"
    />
  </AuthCard>
</template>
