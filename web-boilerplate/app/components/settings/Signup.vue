<script setup lang="ts">
import type { Settings } from '#shared/types/api'

const props = defineProps<{ settings: Settings, canEdit: boolean }>()
const emit = defineEmits<{ saved: [settings: Settings] }>()

const rpc = useRpc()
const notify = useNotify()

const build = () => ({
  requireApproval: props.settings.signup.requireApproval,
  requireEmailVerification: props.settings.signup.requireEmailVerification,
  newDeviceAlerts: props.settings.notifications.newDeviceAlerts,
  allowUserOptOut: props.settings.notifications.allowUserOptOut,
  onboardingSms: props.settings.notifications.onboardingSms,
  inApp: props.settings.notifications.inApp,
  email: props.settings.notifications.email,
  sms: props.settings.notifications.sms
})

const draft = ref(build())
const saving = ref(false)

watch(() => props.settings, () => {
  draft.value = build()
})

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(build()))

async function save() {
  if (saving.value) return
  saving.value = true
  const { requireApproval, requireEmailVerification, ...notifications } = draft.value
  try {
    const next = await rpc.call('settings.update', { signup: { requireApproval, requireEmailVerification }, notifications })
    emit('saved', next)
    notify.success('Settings saved')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="save">
    <UAlert
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      description="To open or close sign-up for everyone, use the Sign-up switch under Features."
    />
    <section class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">
        New accounts
      </h3>
      <USwitch v-model="draft.requireApproval" label="An administrator approves new accounts" :disabled="!canEdit" />
      <USwitch v-model="draft.requireEmailVerification" label="People confirm their email first" :disabled="!canEdit" />
    </section>
    <section class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">
        Messages
      </h3>
      <USwitch v-model="draft.newDeviceAlerts" label="Email people when their account is used on a new device" :disabled="!canEdit" />
      <USwitch v-model="draft.allowUserOptOut" label="Let people choose which messages they receive" :disabled="!canEdit" />
      <USwitch v-model="draft.onboardingSms" label="Text people when their account is approved" :disabled="!canEdit" />
      <USwitch v-model="draft.inApp" label="In-app notifications" :disabled="!canEdit" />
      <USwitch v-model="draft.email" label="Email notifications" :disabled="!canEdit" />
      <USwitch v-model="draft.sms" label="Text message notifications" :disabled="!canEdit" />
    </section>
    <div v-if="canEdit" class="flex gap-2">
      <UButton
        type="submit"
        label="Save changes"
        :loading="saving"
        :disabled="!dirty"
      />
      <UButton
        label="Discard"
        color="neutral"
        variant="outline"
        :disabled="!dirty || saving"
        @click="draft = build()"
      />
    </div>
  </form>
</template>
