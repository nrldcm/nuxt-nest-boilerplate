<script setup lang="ts">
import type { MfaEnrollment, MfaStatus } from '#shared/types/api'
import { MFA_CONTEXTS, type SecuritySettings } from '#shared/types/identity-spec'

const props = defineProps<{
  settings: SecuritySettings
  mfa: MfaStatus | null
}>()

const emit = defineEmits<{ changed: [] }>()

const rpc = useRpc()
const notify = useNotify()
const { enabled } = useSystemStatus()
const { load } = useAuth()
const cooldown = useCooldown()
const inapp = useInAppAuthenticator()

const enrollment = ref<MfaEnrollment | null>(null)
const qr = ref('')
const confirmCode = ref('')
const enrolling = ref(false)
const confirming = ref(false)
const confirmError = ref('')

const phone = ref('')
const phoneSent = ref(false)
const phoneCode = ref('')
const phoneBusy = ref(false)
const phoneError = ref('')

const sendingEmail = ref(false)
const togglingEmail = ref(false)
const regenerating = ref(false)
const disableOpen = ref(false)
const disabling = ref(false)
const codes = ref<string[]>([])
const codesOpen = ref(false)

const totpEnabled = computed(() => props.mfa?.enabled ?? props.settings.enrolled.totp)
const smsEnrolled = computed(() => props.settings.available.sms)
// What is really offered (the person's own order, or the organization's), not only what was set up.
const emailActive = computed(() => MFA_CONTEXTS.some(context => props.settings.preferences[context].includes('email')))
const emailAllowed = computed(() => MFA_CONTEXTS.some(context => props.settings.allowed[context].includes('email')))
const approveAllowed = computed(() => props.settings.allowed.login.includes('approve') || props.settings.allowed.sensitive.includes('approve'))
const approveOn = computed(() => approveAllowed.value && enabled('mfa.approve'))

// The in-app authenticator: the switch follows what the server says; turning it on asks for a verification code first.
const inappOn = ref(props.settings.inappAuthenticator?.enabled ?? false)
const inappBusy = ref(false)
const inappAvailable = computed(() => props.settings.inappAuthenticator?.available ?? false)
const inappReason = computed(() => {
  if (inappAvailable.value) return ''
  return enabled('mfa.inapp') ? 'Your organization does not use this method.' : 'It is switched off for now.'
})
watch(() => props.settings.inappAuthenticator, (value) => {
  inappOn.value = value?.enabled ?? false
  inapp.apply(props.settings)
}, { immediate: true, deep: true })

async function setInapp(value: boolean) {
  if (inappBusy.value || value === inappOn.value) return
  inappBusy.value = true
  try {
    await rpc.call(value ? 'auth.inappEnable' : 'auth.inappDisable')
    inappOn.value = value
    // The icon next to the bell appears or goes away at once, without a reload.
    inapp.set(value)
    emit('changed')
    notify.success(value ? 'In-app authenticator turned on' : 'In-app authenticator turned off')
  } catch (error) {
    // A cancelled check leaves the switch where it was: off.
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    inappBusy.value = false
  }
}

async function startEnroll() {
  if (enrolling.value) return
  enrolling.value = true
  confirmError.value = ''
  try {
    const result = await rpc.call('auth.mfaEnroll')
    const { toDataURL } = await import('qrcode')
    qr.value = await toDataURL(result.uri, { margin: 1, width: 224, errorCorrectionLevel: 'M' })
    enrollment.value = result
    confirmCode.value = ''
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    enrolling.value = false
  }
}

function cancelEnroll() {
  enrollment.value = null
  qr.value = ''
  confirmCode.value = ''
}

async function confirmEnroll() {
  if (confirming.value) return
  if (confirmCode.value.length !== 6 || confirming.value) return
  confirming.value = true
  confirmError.value = ''
  try {
    const result = await rpc.call('auth.mfaConfirm', { code: confirmCode.value })
    codes.value = result.recoveryCodes
    codesOpen.value = true
    cancelEnroll()
    await Promise.all([load(), Promise.resolve(emit('changed'))])
    notify.success('Authenticator app added')
  } catch (error) {
    if (isStepUpCancelled(error)) return
    confirmError.value = describeError(error).message
    confirmCode.value = ''
  } finally {
    confirming.value = false
  }
}

async function regenerate() {
  if (regenerating.value) return
  regenerating.value = true
  try {
    const result = await rpc.call('auth.mfaRecoveryCodes')
    codes.value = result.recoveryCodes
    codesOpen.value = true
    emit('changed')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    regenerating.value = false
  }
}

async function disable() {
  if (disabling.value) return
  disabling.value = true
  try {
    await rpc.call('auth.mfaDisable')
    disableOpen.value = false
    await load()
    emit('changed')
    notify.success('Authenticator app removed')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    disabling.value = false
  }
}

async function sendPhone() {
  if (phoneBusy.value) return
  phoneBusy.value = true
  phoneError.value = ''
  try {
    const result = await rpc.call('auth.phoneStart', { phone: phone.value })
    phoneSent.value = true
    phoneCode.value = ''
    cooldown.start(result.resendAfterSeconds)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const failure = classifyMfaError(error)
    phoneError.value = failure.message
    if (failure.retryAfter) cooldown.start(failure.retryAfter)
  } finally {
    phoneBusy.value = false
  }
}

async function verifyPhone() {
  if (phoneBusy.value) return
  if (phoneCode.value.length !== 6 || phoneBusy.value) return
  phoneBusy.value = true
  phoneError.value = ''
  try {
    await rpc.call('auth.phoneVerify', { code: phoneCode.value })
    phoneSent.value = false
    phone.value = ''
    emit('changed')
    notify.success('Phone number verified')
  } catch (error) {
    phoneError.value = classifyMfaError(error).message
    phoneCode.value = ''
  } finally {
    phoneBusy.value = false
  }
}

async function resendEmail() {
  if (sendingEmail.value) return
  sendingEmail.value = true
  try {
    await rpc.call('auth.resendVerification')
    notify.success('Verification email sent', 'Open the link in your inbox to finish.')
  } catch (error) {
    notify.error(error)
  } finally {
    sendingEmail.value = false
  }
}

async function toggleEmail() {
  if (togglingEmail.value) return
  togglingEmail.value = true
  try {
    const preferences = Object.fromEntries(MFA_CONTEXTS
      .filter(context => props.settings.allowed[context].includes('email'))
      .map(context => [context, [...props.settings.preferences[context].filter(method => method !== 'email'), 'email']]))
    await rpc.call('auth.securitySettingsUpdate', { preferences })
    emit('changed')
    notify.success('Email codes turned on')
  } catch (error) {
    notify.error(error)
  } finally {
    togglingEmail.value = false
  }
}

async function copyCodes() {
  await navigator.clipboard?.writeText(codes.value.join('\n'))
  notify.success('Copied backup codes')
}

function downloadCodes() {
  const url = URL.createObjectURL(new Blob([`${codes.value.join('\n')}\n`], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'backup-codes.txt'
  link.click()
  URL.revokeObjectURL(url)
}

function closeCodes() {
  codesOpen.value = false
  codes.value = []
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <UPageCard
      title="Authenticator app"
      description="Codes from an app such as Google Authenticator, 1Password or Authy."
      variant="subtle"
    >
      <UAlert
        v-if="!enabled('mfa.totp')"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        description="Authenticator codes are temporarily unavailable."
      />
      <div v-else-if="enrollment" class="flex flex-col gap-4">
        <p class="text-sm text-muted">
          Scan the QR code with your authenticator app, then enter the 6-digit code it shows.
        </p>
        <div class="flex flex-wrap items-start gap-5">
          <img
            v-if="qr"
            :src="qr"
            alt="QR code for your authenticator app"
            width="224"
            height="224"
            class="rounded-md bg-white p-1"
          >
          <div class="flex min-w-0 flex-col gap-2">
            <p class="text-xs text-muted">
              Cannot scan? Enter this key manually:
            </p>
            <code class="font-mono text-sm break-all select-all">{{ enrollment.secret }}</code>
          </div>
        </div>
        <UFormField label="Verification code" :error="confirmError || undefined">
          <OtpInput
            v-model="confirmCode"
            :invalid="!!confirmError"
            :disabled="confirming"
            autofocus
            @complete="confirmEnroll"
          />
        </UFormField>
        <div class="flex gap-2">
          <UButton
            label="Verify and add"
            :loading="confirming"
            :disabled="confirmCode.length < 6"
            @click="confirmEnroll"
          />
          <UButton
            label="Cancel"
            color="neutral"
            variant="outline"
            @click="cancelEnroll"
          />
        </div>
      </div>
      <div v-else-if="totpEnabled" class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <UBadge color="success" variant="subtle">
            Active
          </UBadge>
          <span class="text-sm text-muted">{{ mfa?.recoveryCodesRemaining ?? 0 }} backup codes left</span>
        </div>
        <UButton
          label="Remove authenticator app"
          color="error"
          variant="subtle"
          class="w-fit"
          @click="disableOpen = true"
        />
      </div>
      <div v-else class="flex flex-col gap-3">
        <UBadge color="neutral" variant="subtle" class="w-fit">
          Not set up
        </UBadge>
        <UButton
          label="Set up authenticator"
          icon="i-lucide-smartphone"
          class="w-fit"
          :loading="enrolling"
          @click="startEnroll"
        />
      </div>

      <USeparator />
      <div class="flex items-start justify-between gap-4" data-testid="inapp-card">
        <div class="flex min-w-0 flex-col gap-1">
          <p id="inapp-title" class="text-sm font-medium text-highlighted">
            In-app authenticator
          </p>
          <p id="inapp-help" class="text-sm text-muted">
            Shows a code next to the notification bell. Use it whenever another device, another browser or a connected app asks you to confirm it is you, not only to sign in.
          </p>
          <p v-if="inappReason" class="text-xs text-muted" data-testid="inapp-reason">
            {{ inappReason }}
          </p>
        </div>
        <USwitch
          :model-value="inappOn"
          aria-labelledby="inapp-title"
          aria-describedby="inapp-help"
          class="shrink-0"
          :loading="inappBusy"
          :disabled="inappBusy || (!inappAvailable && !inappOn)"
          @update:model-value="setInapp"
        />
      </div>
    </UPageCard>

    <UPageCard
      title="SMS"
      description="A code sent by text message to your phone."
      variant="subtle"
    >
      <UAlert
        v-if="!enabled('mfa.sms')"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        description="Text message codes are temporarily unavailable."
      />
      <div v-else class="flex flex-col gap-3">
        <div class="flex items-center gap-2">
          <UBadge :color="smsEnrolled ? 'success' : 'neutral'" variant="subtle">
            {{ smsEnrolled ? 'Verified' : 'Not verified' }}
          </UBadge>
        </div>
        <form v-if="!phoneSent" class="flex max-w-sm flex-col gap-3" @submit.prevent="sendPhone">
          <UFormField :label="smsEnrolled ? 'Change phone number' : 'Phone number'" help="Include the country code, for example +639171234567." :error="phoneError || undefined">
            <UInput
              v-model="phone"
              type="tel"
              autocomplete="tel"
              placeholder="+639171234567"
              class="w-full"
            />
          </UFormField>
          <UButton
            type="submit"
            label="Send code"
            class="w-fit"
            :loading="phoneBusy"
            :disabled="!/^\+[1-9]\d{7,14}$/.test(phone.trim())"
          />
        </form>
        <div v-else class="flex flex-col gap-3">
          <p class="text-sm text-muted">
            We are sending a 6-digit code to {{ phone }}.
          </p>
          <UFormField label="Code" :error="phoneError || undefined">
            <OtpInput
              v-model="phoneCode"
              :invalid="!!phoneError"
              :disabled="phoneBusy"
              autofocus
              @complete="verifyPhone"
            />
          </UFormField>
          <div class="flex flex-wrap gap-2">
            <UButton
              label="Verify"
              :loading="phoneBusy"
              :disabled="phoneCode.length < 6"
              @click="verifyPhone"
            />
            <UButton
              :label="cooldown.remaining.value > 0 ? `Resend in ${cooldown.remaining.value}s` : 'Resend code'"
              color="neutral"
              variant="outline"
              :disabled="cooldown.remaining.value > 0 || phoneBusy"
              @click="sendPhone"
            />
            <UButton
              label="Use a different number"
              color="neutral"
              variant="ghost"
              @click="phoneSent = false"
            />
          </div>
        </div>
      </div>
    </UPageCard>

    <UPageCard
      title="Email"
      description="A code sent to your account email address."
      variant="subtle"
    >
      <UAlert
        v-if="!enabled('mfa.email')"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        description="Email codes are temporarily unavailable."
      />
      <div v-else class="flex flex-wrap items-center gap-3">
        <UBadge :color="settings.available.email ? 'success' : 'warning'" variant="subtle">
          {{ settings.available.email ? 'Verified' : 'Not verified' }}
        </UBadge>
        <UBadge v-if="settings.available.email" :color="emailActive ? 'success' : 'neutral'" variant="subtle">
          {{ emailActive ? 'Used for codes' : 'Not used for codes' }}
        </UBadge>
        <UButton
          v-if="!settings.available.email"
          label="Send verification link"
          color="neutral"
          variant="outline"
          size="sm"
          :loading="sendingEmail"
          @click="resendEmail"
        />
        <UButton
          v-else-if="!emailActive && emailAllowed"
          label="Use email codes"
          color="neutral"
          variant="outline"
          size="sm"
          :loading="togglingEmail"
          @click="toggleEmail"
        />
      </div>
    </UPageCard>

    <SecurityPasskeys />

    <UPageCard
      title="Approve on another device"
      description="When you sign in somewhere new, a device where you are already signed in asks you to approve it. There is nothing to set up."
      variant="subtle"
    >
      <div class="flex flex-col gap-2 text-sm text-muted" data-testid="approve-explainer">
        <div class="flex flex-wrap items-center gap-3">
          <UBadge :color="approveOn ? 'success' : 'neutral'" variant="subtle">
            {{ approveOn ? 'Available' : 'Not available' }}
          </UBadge>
          <span v-if="!approveAllowed">Your organization does not use this method.</span>
          <span v-else-if="!enabled('mfa.approve')">It is switched off for now.</span>
        </div>
        <p>
          It is offered when you have another open session that you signed in to with a code (or on a device you trust), that was active in the last few minutes, and that is not the device you are signing in on.
          That device shows the browser, system, place and time of the new sign-in. Pick the number it shows, then Approve, Deny, or Block device.
        </p>
        <p>
          If the two devices cannot reach each other in time, type the 6-digit code shown on your other device instead. You can put this method first or last in <ULink to="/profile?tab=methods">your method order</ULink>.
        </p>
      </div>
    </UPageCard>

    <UPageCard
      title="Backup codes"
      description="Single-use codes for when your other methods are not available."
      variant="subtle"
    >
      <div class="flex flex-wrap items-center gap-3">
        <UBadge :color="settings.enrolled.backup ? 'success' : 'neutral'" variant="subtle">
          {{ settings.enrolled.backup ? `${mfa?.recoveryCodesRemaining ?? 0} left` : 'None yet' }}
        </UBadge>
        <UButton
          :label="settings.enrolled.backup ? 'Generate new codes' : 'Generate codes'"
          color="neutral"
          variant="outline"
          size="sm"
          :loading="regenerating"
          :disabled="!enabled('mfa.backup') || (!totpEnabled && !settings.enrolled.backup)"
          @click="regenerate"
        />
        <span v-if="!totpEnabled && !settings.enrolled.backup" class="text-xs text-muted">Set up the authenticator app first.</span>
      </div>
    </UPageCard>

    <UModal
      v-model:open="codesOpen"
      title="Your backup codes"
      description="Each code works once. They are shown only now, so store them somewhere safe."
      :dismissible="false"
    >
      <template #body>
        <div class="grid grid-cols-2 gap-2 font-mono text-sm">
          <code v-for="code in codes" :key="code" class="rounded-md bg-elevated/50 px-2 py-1 select-all">{{ code }}</code>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-between">
          <div class="flex gap-2">
            <UButton
              label="Copy"
              icon="i-lucide-copy"
              color="neutral"
              variant="outline"
              @click="copyCodes"
            />
            <UButton
              label="Download"
              icon="i-lucide-download"
              color="neutral"
              variant="outline"
              @click="downloadCodes"
            />
          </div>
          <UButton label="I saved them" @click="closeCodes" />
        </div>
      </template>
    </UModal>

    <ConfirmModal
      v-model:open="disableOpen"
      title="Remove authenticator app"
      confirm-label="Remove"
      color="error"
      :loading="disabling"
      @confirm="disable"
    >
      <p class="text-sm text-muted">
        You will no longer be able to use codes from your authenticator app. You will be asked to confirm it is you first.
      </p>
    </ConfirmModal>
  </div>
</template>
