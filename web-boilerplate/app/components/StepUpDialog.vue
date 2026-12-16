<script setup lang="ts">
import type { MfaMethodOption } from '#shared/types/identity-spec'
import { STEP_UP_ACTION_LABELS } from '#shared/types/step-up-actions'

const stepUp = useStepUp()
const rpc = useRpc()

const methods = ref<MfaMethodOption[]>([])
const loading = ref(false)
const problem = ref('')
const enroll = ref(false)
const attempt = ref(0)

const open = computed({
  get: () => stepUp.state.value.open,
  set: (value: boolean) => {
    if (!value && stepUp.state.value.open) stepUp.cancel()
  }
})

// The title says what is about to happen, so the person knows what they are confirming.
const title = computed(() => {
  const { action } = stepUp.state.value
  return action ? STEP_UP_ACTION_LABELS[action] : 'Confirm it is you'
})
const description = computed(() => stepUp.state.value.action
  ? 'Confirm it is you with one of your methods to continue.'
  : 'For your security, verify with one of your methods to continue.')

async function start() {
  loading.value = true
  problem.value = ''
  enroll.value = false
  methods.value = []
  try {
    const { context, action } = stepUp.state.value
    const result = await rpc.call('auth.stepUpStart', action ? { context, action } : { context })
    if (!result.required) {
      stepUp.done()
      return
    }
    methods.value = result.methods
    attempt.value += 1
  } catch (error) {
    const info = describeError(error)
    enroll.value = info.errorCode === 'mfa_method_unavailable'
    problem.value = enroll.value
      ? 'You need a second verification method before you can do this. Add one in your security settings.'
      : info.message
  } finally {
    loading.value = false
  }
}

watch(() => stepUp.state.value.open, (value) => {
  if (value) void start()
}, { immediate: true })

async function cancelled() {
  await rpc.call('auth.mfaCancel').catch(() => undefined)
  stepUp.cancel()
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="description"
    :dismissible="false"
    :ui="{ overlay: 'z-60', content: 'z-60 sm:max-w-md' }"
  >
    <template #body>
      <div v-if="loading" class="flex flex-col gap-3" aria-busy="true">
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-12 w-full" />
        <USkeleton class="h-9 w-full" />
      </div>
      <div v-else-if="problem" class="flex flex-col gap-3">
        <UAlert
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :description="problem"
          role="alert"
        />
        <div class="flex justify-end gap-2">
          <UButton
            label="Close"
            color="neutral"
            variant="outline"
            @click="cancelled"
          />
          <UButton
            v-if="enroll"
            label="Open security settings"
            to="/profile?tab=methods"
            @click="stepUp.cancel()"
          />
          <UButton v-else label="Try again" @click="start" />
        </div>
      </div>
      <MfaVerifier
        v-else-if="methods.length"
        :key="attempt"
        :methods="methods"
        kind="step_up"
        @stepped-up="stepUp.done()"
        @expired="start"
        @cancel="cancelled"
      />
    </template>
  </UModal>
</template>
