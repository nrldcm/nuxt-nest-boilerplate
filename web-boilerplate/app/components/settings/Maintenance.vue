<script setup lang="ts">
import type { Settings } from '#shared/types/api'

const props = defineProps<{ settings: Settings, canEdit: boolean }>()
const emit = defineEmits<{ saved: [settings: Settings] }>()

const rpc = useRpc()
const notify = useNotify()

const build = () => ({
  enabled: props.settings.maintenance.enabled,
  message: props.settings.maintenance.message,
  startsAt: toLocalInput(props.settings.maintenance.startsAt),
  endsAt: toLocalInput(props.settings.maintenance.endsAt),
  allowRoles: [...props.settings.maintenance.allowRoles]
})

const draft = ref(build())
const saving = ref(false)
const confirmOpen = ref(false)

watch(() => props.settings, () => {
  draft.value = build()
})

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(build()))
const turningOn = computed(() => draft.value.enabled && !props.settings.maintenance.enabled)
const windowInvalid = computed(() => {
  const start = fromLocalInput(draft.value.startsAt)
  const end = fromLocalInput(draft.value.endsAt)
  return !!start && !!end && start >= end
})
const noAdminRole = computed(() => draft.value.allowRoles.length === 0)

function requestSave() {
  if (turningOn.value) confirmOpen.value = true
  else void save()
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const next = await rpc.call('settings.update', {
      maintenance: {
        enabled: draft.value.enabled,
        message: draft.value.message.trim() || 'We are upgrading the system.',
        startsAt: fromLocalInput(draft.value.startsAt),
        endsAt: fromLocalInput(draft.value.endsAt),
        allowRoles: draft.value.allowRoles
      }
    })
    confirmOpen.value = false
    emit('saved', next)
    notify.success('Maintenance settings saved')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-5" @submit.prevent="requestSave">
    <UAlert
      v-if="settings.maintenance.enabled"
      color="warning"
      variant="subtle"
      icon="i-lucide-wrench"
      title="Maintenance mode is on"
      description="Only the allowed roles can use the system right now."
    />
    <div class="flex items-start justify-between gap-4 rounded-lg p-4 ring ring-default">
      <div>
        <p class="text-sm font-medium text-highlighted">
          Maintenance mode
        </p>
        <p class="text-xs text-muted">
          Everyone except the allowed roles sees a maintenance page. Signing in stays open so allowed roles can get in.
        </p>
      </div>
      <USwitch
        v-model="draft.enabled"
        :label="draft.enabled ? 'On' : 'Off'"
        :disabled="!canEdit"
        aria-label="Maintenance mode"
      />
    </div>
    <UFormField label="Message people see" required>
      <UTextarea
        v-model="draft.message"
        :rows="2"
        :maxlength="500"
        class="w-full"
        :disabled="!canEdit"
      />
    </UFormField>
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <UFormField label="Starts" hint="Optional" help="Leave empty to start when you switch it on.">
        <UInput
          v-model="draft.startsAt"
          type="datetime-local"
          class="w-full"
          :disabled="!canEdit"
        />
      </UFormField>
      <UFormField
        label="Expected end"
        hint="Optional"
        :error="windowInvalid ? 'The end must be after the start' : undefined"
        help="Shown to people as the expected return time."
      >
        <UInput
          v-model="draft.endsAt"
          type="datetime-local"
          class="w-full"
          :disabled="!canEdit"
        />
      </UFormField>
    </div>
    <UFormField label="Roles that can still use the system" help="Type a role name and press Enter, for example super_admin. Keep developer in the list, or nobody can open the system tools during maintenance.">
      <UInputTags v-model="draft.allowRoles" class="w-full" :disabled="!canEdit" />
    </UFormField>
    <UAlert
      v-if="noAdminRole && draft.enabled"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      description="No role is allowed. Nobody, including you, will be able to use the system until maintenance ends."
    />
    <div v-if="canEdit" class="flex gap-2">
      <UButton
        type="submit"
        label="Save changes"
        :loading="saving"
        :disabled="!dirty || windowInvalid || !draft.message.trim()"
      />
      <UButton
        label="Discard"
        color="neutral"
        variant="outline"
        :disabled="!dirty || saving"
        @click="draft = build()"
      />
    </div>

    <ConfirmModal
      v-model:open="confirmOpen"
      title="Turn on maintenance mode?"
      confirm-label="Turn on"
      color="warning"
      :loading="saving"
      @confirm="save"
    >
      <p class="text-sm text-muted">
        Everyone outside the allowed roles is blocked straight away, including people who are signed in.
      </p>
    </ConfirmModal>
  </form>
</template>
