<script setup lang="ts">
import type { MfaMethod, MfaMethodOption } from '#shared/types/identity-spec'
import type { Me } from '#shared/types/api'

const props = defineProps<{
  methods: MfaMethodOption[]
  kind: 'login' | 'step_up'
  /** Days this device can be trusted for; 0 or missing hides the choice. */
  trustDays?: number
  recoveryTo?: string
}>()

const emit = defineEmits<{
  authenticated: [me: Me]
  steppedUp: []
  expired: []
  cancel: []
}>()

const rpc = useRpc()
const passkeys = usePasskeys()
const passkeySupport = usePasskeySupport()
const { enabled, message: featureNote } = useSystemStatus()
const resend = useCooldown()
const expiry = useCooldown()

const available = computed(() => props.methods.filter(method => enabled(`mfa.${method.type}`)))
const unavailableNotes = computed(() => props.methods
  .filter(method => !enabled(`mfa.${method.type}`))
  .map(method => featureNote(`mfa.${method.type}`) ?? `${METHOD_LABELS[method.type]} is temporarily unavailable.`))

const current = ref<MfaMethod | null>(null)
/** Codes already on their way, so switching method and back does not ask for a new one. */
const codes = new Map<MfaMethod, { resendAt: number, expiresAt: number }>()
const code = ref('')
const trust = ref(false)
const trustInfoOpen = ref(false)
const backup = ref('')
const busy = ref(false)
const sending = ref(false)
const sent = ref(false)
const failure = ref('')
const failureKind = ref<'invalid' | 'other' | 'locked' | 'expired' | null>(null)
const lockedFor = useCooldown()
/** "Approve on another device": the request, the wait, and the code typed instead. */
const showCode = ref(false)
const approval = useApprovalWait({
  rememberDevice: () => trust.value && !!props.trustDays,
  onFinished: (result) => {
    if (result.status === 'authenticated') emit('authenticated', result.me)
    else emit('steppedUp')
  },
  onSessionLost: () => emit('expired')
})
const approving = computed(() => current.value === 'approve')
const usingPasskey = computed(() => current.value === 'passkey')
/** A code is typed for every method except a passkey, and for "approve" only after "Enter the code shown on your other device". */
const codeInput = computed(() => !usingPasskey.value && (!approving.value || showCode.value))
const approvalEnded = computed(() => ['denied', 'blocked', 'expired', 'failed'].includes(approval.state.value))

const option = computed(() => available.value.find(method => method.type === current.value))
const needsSend = computed(() => current.value === 'sms' || current.value === 'email')
const alternatives = computed(() => available.value.filter(method => method.type !== current.value))
const hint = computed(() => {
  if (!option.value) return ''
  if (needsSend.value) {
    return sent.value
      ? `We are sending a 6-digit code to ${option.value.target ?? 'you'}.`
      : `We will send a 6-digit code to ${option.value.target ?? 'you'}.`
  }
  if (option.value.type === 'passkey') return 'Use the passkey of this device, a phone or a security key. You confirm with your fingerprint, face, PIN or screen lock.'
  if (option.value.type === 'approve') {
    return props.kind === 'step_up'
      ? 'Open the app on another device where you are already signed in. It will ask you to approve this request.'
      : 'Open the app on a device where you are already signed in. It will ask you to approve this sign-in.'
  }
  if (option.value.type === 'totp' && option.value.inApp) {
    return `${METHOD_HINTS.totp}, or the code beside the bell on another device where you are signed in`
  }
  if (option.value.type === 'inapp' && props.kind === 'step_up') {
    return `${METHOD_HINTS.inapp}. The code shown on this device does not work here.`
  }
  return METHOD_HINTS[option.value.type]
})
const expiredCode = computed(() => needsSend.value && sent.value && expiry.remaining.value === 0)
const locked = computed(() => lockedFor.remaining.value > 0)
const ready = computed(() => current.value === 'backup' ? backup.value.trim().length > 0 : code.value.length === 6)

function clearFailure() {
  failure.value = ''
  failureKind.value = null
}

function fail(error: unknown) {
  const result = classifyMfaError(error)
  if (result.kind === 'session') {
    emit('expired')
    return
  }
  failure.value = result.message
  if (result.kind === 'unavailable' && current.value) {
    const next = alternatives.value[0]
    failureKind.value = 'other'
    if (next) void choose(next.type)
    return
  }
  if (result.kind === 'cooldown' && result.retryAfter) resend.start(result.retryAfter)
  if (result.kind === 'expired') {
    expiry.stop()
    expiry.remaining.value = 0
  }
  if (result.kind === 'locked') {
    lockedFor.start(result.retryAfter ?? 30)
    failureKind.value = 'locked'
    return
  }
  failureKind.value = result.kind === 'invalid' ? 'invalid' : result.kind === 'expired' ? 'expired' : 'other'
  code.value = ''
}

/** Asking for too many codes pauses sending for this method only. The others, and a code already sent, still work. */
function failSend(error: unknown) {
  const result = classifyMfaError(error)
  if (result.kind !== 'locked') {
    fail(error)
    return
  }
  resend.start(result.retryAfter ?? 60)
  failureKind.value = 'other'
  failure.value = alternatives.value.length > 0
    ? 'You have asked for several codes already. Use another way below, or try again later.'
    : 'You have asked for several codes already. Please try again later.'
}

async function sendCode() {
  if (!needsSend.value || sending.value || resend.remaining.value > 0 || !current.value) return
  const method = current.value as 'sms' | 'email'
  sending.value = true
  clearFailure()
  try {
    const result = await rpc.call('auth.mfaChallenge', { method })
    codes.set(method, { resendAt: Date.now() + result.resendAfterSeconds * 1000, expiresAt: Date.now() + result.expiresInSeconds * 1000 })
    if (current.value === method) showSent(method)
  } catch (error) {
    if (current.value === method) failSend(error)
  } finally {
    sending.value = false
  }
  if (current.value !== method && needsSend.value && !sent.value) await sendCode()
}

function showSent(method: MfaMethod): boolean {
  const pending = codes.get(method)
  if (!pending || pending.expiresAt <= Date.now()) return false
  sent.value = true
  resend.start((pending.resendAt - Date.now()) / 1000)
  expiry.start((pending.expiresAt - Date.now()) / 1000)
  return true
}

async function choose(method: MfaMethod) {
  current.value = method
  sent.value = false
  code.value = ''
  backup.value = ''
  resend.stop()
  resend.remaining.value = 0
  expiry.stop()
  expiry.remaining.value = 0
  clearFailure()
  showCode.value = false
  approval.stop()
  if (method === 'approve') {
    await approval.start()
    return
  }
  if (!showSent(method)) await sendCode()
}

/** The passkey prompt of this device (or phone, or security key). A cancelled prompt is not an error of the sign-in: try again. */
async function usePasskey() {
  if (busy.value || locked.value || !usingPasskey.value) return
  busy.value = true
  clearFailure()
  try {
    await passkeySupport.check()
    if (!passkeySupport.supported.value) {
      failureKind.value = 'other'
      failure.value = PASSKEYS_UNSUPPORTED
      return
    }
    const result = await passkeys.verify(trust.value && !!props.trustDays)
    approval.stop()
    if (result.status === 'authenticated') emit('authenticated', result.me)
    else emit('steppedUp')
  } catch (error) {
    // A dead session answers "invalid" too: with a passkey that is never a wrong code.
    if (describeError(error).errorCode === 'mfa_invalid' || classifyMfaError(error).kind === 'session') {
      emit('expired')
      return
    }
    const message = passkeyFailureMessage(error, 'verify')
    if (message) {
      failureKind.value = 'other'
      failure.value = message
    }
  } finally {
    busy.value = false
  }
}

async function verify() {
  if (!current.value || busy.value || !ready.value || locked.value) return
  busy.value = true
  clearFailure()
  try {
    const result = await rpc.call('auth.mfaVerify', {
      method: current.value,
      code: current.value === 'backup' ? backup.value.trim() : code.value,
      ...(trust.value && props.trustDays ? { rememberDevice: true } : {})
    })
    approval.stop()
    if (result.status === 'authenticated') emit('authenticated', result.me)
    else emit('steppedUp')
  } catch (error) {
    fail(error)
  } finally {
    busy.value = false
  }
}

watch(available, (list) => {
  if (current.value && !list.some(method => method.type === current.value) && list[0]) void choose(list[0].type)
})

onMounted(() => {
  if (available.value[0]) void choose(available.value[0].type)
})

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
</script>

<template>
  <div class="flex flex-col gap-5">
    <UAlert
      v-if="available.length === 0"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="Verification is temporarily unavailable"
      description="Every way to verify your sign-in is switched off at the moment. Please try again later."
    />

    <template v-else-if="option">
      <div class="flex flex-col gap-4">
        <div class="flex items-start gap-3">
          <span class="flex size-9 shrink-0 items-center justify-center rounded-md bg-elevated">
            <UIcon :name="METHOD_ICONS[option.type]" class="size-5 text-highlighted" />
          </span>
          <div class="min-w-0">
            <p class="font-medium text-highlighted">
              {{ METHOD_LABELS[option.type] }}
            </p>
            <p class="text-sm text-muted" aria-live="polite">
              {{ hint }}
            </p>
          </div>
        </div>

        <UAlert
          v-if="failure"
          :color="failureKind === 'invalid' ? 'warning' : 'error'"
          variant="subtle"
          :icon="locked ? 'i-lucide-lock' : 'i-lucide-circle-x'"
          :description="failure"
          role="alert"
        />

        <form class="flex flex-col gap-4" @submit.prevent="verify">
          <div v-if="approving" class="flex flex-col gap-3" data-testid="approve-view">
            <div v-if="approval.state.value === 'starting' || approval.state.value === 'idle'" class="flex flex-col gap-2" aria-busy="true">
              <USkeleton class="mx-auto h-16 w-28" />
              <p class="text-center text-sm text-muted">
                Sending the request to your other device…
              </p>
            </div>
            <div v-else-if="approval.state.value === 'waiting'" class="flex flex-col items-center gap-3 rounded-md bg-elevated/60 p-4 text-center">
              <p class="text-sm text-muted">
                Pick this number on your other device:
              </p>
              <p class="text-5xl font-semibold tabular-nums tracking-wide text-highlighted" data-testid="approve-number" :aria-label="`The number to pick is ${approval.number.value}`">
                {{ approval.number.value }}
              </p>
              <p class="flex items-center gap-2 text-sm text-muted" role="status" aria-live="polite">
                <span class="flex gap-1" aria-hidden="true">
                  <span
                    v-for="dot in 3"
                    :key="dot"
                    class="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"
                    :style="{ animationDelay: `${(dot - 1) * 200}ms` }"
                  />
                </span>
                Waiting for your answer · {{ clock(approval.secondsLeft.value) }} left
              </p>
            </div>
            <div v-else-if="approvalEnded" class="flex flex-col gap-3" data-testid="approve-ended">
              <UAlert
                :color="approval.state.value === 'expired' ? 'warning' : 'error'"
                variant="subtle"
                :icon="approval.state.value === 'blocked' ? 'i-lucide-ban' : approval.state.value === 'expired' ? 'i-lucide-clock' : 'i-lucide-circle-x'"
                :title="approval.state.value === 'denied' ? (kind === 'step_up' ? 'The request was refused' : 'The sign-in was refused') : approval.state.value === 'blocked' ? 'This device was blocked' : approval.state.value === 'expired' ? 'The request ran out of time' : 'We could not ask your other device'"
                :description="approval.state.value === 'denied'
                  ? `You, or someone with your account, refused this ${kind === 'step_up' ? 'request' : 'sign-in'} on another device. You can use another way below.`
                  : approval.state.value === 'blocked'
                    ? kind === 'step_up'
                      ? 'This device was blocked from your other device and signed out. If that was a mistake, sign in from a device you used before and unblock it in your profile.'
                      : 'This device was blocked from your other device, so it cannot sign in. If that was a mistake, sign in from a device you used before and unblock it in your profile.'
                    : approval.state.value === 'expired'
                      ? 'Nobody answered in time. Send a new request, or use another way below.'
                      : approval.problem.value || 'Try again, or use another way below.'"
                role="alert"
              />
              <UButton
                v-if="approval.state.value === 'blocked'"
                label="Start over"
                block
                @click="emit('cancel')"
              />
              <UButton
                v-else-if="approval.state.value !== 'denied'"
                label="Send a new request"
                variant="outline"
                color="neutral"
                block
                @click="choose('approve')"
              />
            </div>
            <UButton
              v-if="!showCode && approval.state.value !== 'blocked'"
              label="Didn't get it? Enter the code shown on your other device"
              variant="link"
              color="neutral"
              size="sm"
              class="self-center text-center"
              @click="showCode = true"
            />
          </div>
          <template v-if="option.type === 'backup'">
            <UFormField label="Backup code">
              <UInput
                v-model="backup"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                class="w-full"
                :disabled="locked"
                autofocus
              />
            </UFormField>
          </template>
          <div v-else-if="usingPasskey" class="flex flex-col gap-3" data-testid="passkey-view">
            <UButton
              label="Use your passkey"
              icon="i-lucide-fingerprint"
              block
              :loading="busy"
              :disabled="locked"
              data-testid="passkey-verify"
              @click="usePasskey"
            />
          </div>
          <OtpInput
            v-else-if="codeInput"
            v-model="code"
            :invalid="failureKind === 'invalid'"
            :disabled="busy || locked || (needsSend && !sent) || expiredCode"
            autofocus
            @complete="verify"
          />

          <p v-if="needsSend && sent" class="text-center text-xs text-muted" aria-live="off">
            <template v-if="expiredCode">
              This code has expired.
            </template>
            <template v-else>
              The code expires in {{ clock(expiry.remaining.value) }}.
            </template>
          </p>

          <div v-if="kind === 'login' && trustDays" class="flex items-start gap-1.5">
            <UCheckbox
              v-model="trust"
              :label="`Remember and trust this device for ${trustDays} ${trustDays === 1 ? 'day' : 'days'}`"
              description="You won't be asked for a code when you sign in here."
              :disabled="busy || locked"
            />
            <UModal
              v-model:open="trustInfoOpen"
              title="Remember this device?"
              :ui="{ content: 'sm:max-w-md' }"
            >
              <UButton
                icon="i-lucide-info"
                color="neutral"
                variant="ghost"
                size="xs"
                class="-mt-0.5 shrink-0"
                aria-label="What does remembering this device mean?"
              />
              <template #body>
                <div class="flex flex-col gap-3 text-sm text-muted">
                  <p>
                    This browser will be remembered, and you won't be asked for a verification code when you sign in here for the next {{ trustDays }} {{ trustDays === 1 ? 'day' : 'days' }}.
                  </p>
                  <UAlert
                    color="warning"
                    variant="subtle"
                    icon="i-lucide-triangle-alert"
                    description="Only use this on a device that is yours and that nobody else uses. Never on a shared or public computer."
                  />
                  <p>
                    You still need your password, and sensitive actions still ask for a code. You can stop trusting this device any time in Profile & security → Devices.
                  </p>
                </div>
              </template>
              <template #footer>
                <UButton label="Got it" class="ml-auto" @click="trustInfoOpen = false" />
              </template>
            </UModal>
          </div>

          <UButton
            v-if="codeInput"
            type="submit"
            label="Verify"
            block
            :loading="busy"
            :disabled="!ready || locked || expiredCode"
          />
        </form>

        <UButton
          v-if="needsSend"
          :label="resend.remaining.value > 0 ? `Resend code in ${resend.remaining.value}s` : sent ? 'Resend code' : 'Send code'"
          variant="link"
          color="neutral"
          size="sm"
          class="self-center"
          :loading="sending"
          :disabled="resend.remaining.value > 0"
          @click="sendCode"
        />
      </div>

      <section v-if="alternatives.length > 0" class="flex flex-col gap-2" aria-labelledby="mfa-other-ways">
        <h2 id="mfa-other-ways" class="text-sm text-muted">
          {{ needsSend ? 'Code not arriving? Use another way:' : approving ? 'Not working? Use another way:' : 'Or use another way:' }}
        </h2>
        <button
          v-for="method in alternatives"
          :key="method.type"
          type="button"
          class="flex items-center gap-3 rounded-md p-3 text-left ring ring-accented transition hover:bg-elevated focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-60"
          :disabled="busy"
          @click="choose(method.type)"
        >
          <UIcon :name="METHOD_ICONS[method.type]" class="size-5 shrink-0" />
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium text-highlighted">{{ METHOD_LABELS[method.type] }}</span>
            <span class="block truncate text-xs text-muted">{{ method.target ?? METHOD_HINTS[method.type] }}</span>
          </span>
          <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-muted" />
        </button>
      </section>
      <p v-else-if="needsSend && sent" class="text-center text-xs text-muted">
        {{ option.type === 'email' ? 'Not there yet? Check your spam folder, or resend the code.' : 'Not there yet? It can take a minute, or resend the code.' }}
      </p>
    </template>

    <ul v-if="unavailableNotes.length" class="flex flex-col gap-1 text-xs text-muted">
      <li v-for="note in unavailableNotes" :key="note">
        {{ note }}
      </li>
    </ul>

    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-default pt-3">
      <UButton
        v-if="kind === 'login' && enabled('auth.recovery')"
        label="Lost access to all methods?"
        variant="link"
        color="neutral"
        size="sm"
        :to="recoveryTo ?? '/recovery'"
      />
      <span v-else />
      <UButton
        label="Cancel"
        variant="link"
        color="neutral"
        size="sm"
        @click="emit('cancel')"
      />
    </div>
  </div>
</template>
