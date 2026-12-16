<script setup lang="ts">
type Kind = 'email' | 'phone'

const emit = defineEmits<{ changed: [] }>()

const rpc = useRpc()
const notify = useNotify()
const { me, load } = useAuth()
const { enabled } = useSystemStatus()
const cooldown = useCooldown()

const active = ref<Kind | null>(null)
const value = ref('')
const target = ref('')
const sent = ref(false)
const code = ref('')
const busy = ref(false)
const error = ref('')

interface Row { kind: Kind, title: string, current: string, empty?: string, verified?: boolean, label: string, hint: string, placeholder: string, type: string, autocomplete: string }

const rows = computed(() => {
  const list: Row[] = [{
    kind: 'email',
    title: 'Email address',
    current: me.value?.email ?? '',
    verified: me.value?.emailVerified === true,
    label: 'New email address',
    hint: 'We will send a code to this address to confirm it.',
    placeholder: 'name@example.com',
    type: 'email',
    autocomplete: 'email'
  }]
  if (enabled('mfa.sms')) {
    list.push({
      kind: 'phone',
      title: 'Phone number',
      current: me.value?.phone ?? '',
      empty: 'No phone number',
      label: 'New phone number',
      hint: 'Include the country code, for example +639171234567',
      placeholder: '+639171234567',
      type: 'tel',
      autocomplete: 'tel'
    })
  }
  return list
})

const valid = computed(() => active.value === 'phone'
  ? /^\+[1-9]\d{7,14}$/.test(value.value.trim())
  : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.value.trim()))

function reset() {
  active.value = null
  value.value = ''
  target.value = ''
  sent.value = false
  code.value = ''
  error.value = ''
}

function open(kind: Kind) {
  reset()
  active.value = kind
}

async function send() {
  if (busy.value) return
  const kind = active.value
  if (!kind || busy.value || !valid.value) return
  busy.value = true
  error.value = ''
  try {
    const result = kind === 'email'
      ? await rpc.call('auth.emailStart', { email: value.value })
      : await rpc.call('auth.phoneStart', { phone: value.value })
    target.value = result.target
    sent.value = true
    code.value = ''
    cooldown.start(result.resendAfterSeconds)
  } catch (failure) {
    if (isStepUpCancelled(failure)) return
    const classified = classifyMfaError(failure)
    if (classified.retryAfter) {
      error.value = classified.message
      cooldown.start(classified.retryAfter)
    } else {
      error.value = describeError(failure).message
    }
  } finally {
    busy.value = false
  }
}

async function verify() {
  if (busy.value) return
  const kind = active.value
  if (!kind || code.value.length !== 6 || busy.value) return
  busy.value = true
  error.value = ''
  try {
    if (kind === 'email') await rpc.call('auth.emailVerify', { email: value.value, code: code.value })
    else await rpc.call('auth.phoneVerify', { code: code.value })
    reset()
    await load()
    emit('changed')
    notify.success(kind === 'email' ? 'Email address updated' : 'Phone number updated')
  } catch (failure) {
    if (isStepUpCancelled(failure)) return
    error.value = classifyMfaError(failure).message
    code.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UPageCard
    title="Contact details"
    description="Change where we send your sign-in codes and account messages."
    variant="subtle"
  >
    <ul class="flex flex-col divide-y divide-default">
      <li v-for="row in rows" :key="row.kind" class="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="text-sm font-medium">
              {{ row.title }}
            </p>
            <div v-if="row.current" class="flex items-center gap-2">
              <p class="truncate text-sm text-muted">
                {{ row.current }}
              </p>
              <UBadge
                v-if="row.kind === 'email'"
                :label="row.verified ? 'Verified' : 'Not verified'"
                :color="row.verified ? 'success' : 'neutral'"
                :variant="row.verified ? 'subtle' : 'outline'"
                size="sm"
                :class="row.verified ? '' : 'text-muted'"
              />
            </div>
            <p v-else-if="row.empty" class="text-sm text-muted">
              {{ row.empty }}
            </p>
          </div>
          <UButton
            v-if="active !== row.kind"
            :label="`Change ${row.kind === 'email' ? 'email address' : 'phone number'}`"
            color="neutral"
            variant="outline"
            size="sm"
            @click="open(row.kind)"
          />
        </div>

        <form v-if="active === row.kind && !sent" class="flex max-w-sm flex-col gap-3" @submit.prevent="send">
          <UFormField :label="row.label" :help="row.hint" :error="error || undefined">
            <UInput
              v-model="value"
              :type="row.type"
              :autocomplete="row.autocomplete"
              :placeholder="row.placeholder"
              autofocus
              class="w-full"
            />
          </UFormField>
          <div class="flex flex-wrap gap-2">
            <UButton
              type="submit"
              label="Send code"
              :loading="busy"
              :disabled="!valid || cooldown.remaining.value > 0"
            />
            <UButton
              label="Cancel"
              color="neutral"
              variant="ghost"
              @click="reset"
            />
          </div>
        </form>

        <div v-else-if="active === row.kind" class="flex max-w-sm flex-col gap-3">
          <p class="text-sm text-muted" role="status">
            We are sending a code to {{ target }}.
          </p>
          <UFormField label="Code" :error="error || undefined">
            <OtpInput
              v-model="code"
              :invalid="!!error"
              :disabled="busy"
              autofocus
              @complete="verify"
            />
          </UFormField>
          <div class="flex flex-wrap gap-2">
            <UButton
              label="Verify"
              :loading="busy"
              :disabled="code.length < 6"
              @click="verify"
            />
            <UButton
              :label="cooldown.remaining.value > 0 ? `Resend in ${cooldown.remaining.value}s` : 'Resend code'"
              color="neutral"
              variant="outline"
              :disabled="cooldown.remaining.value > 0 || busy"
              @click="send"
            />
            <UButton
              label="Cancel"
              color="neutral"
              variant="ghost"
              @click="reset"
            />
          </div>
        </div>
      </li>
    </ul>
  </UPageCard>
</template>
