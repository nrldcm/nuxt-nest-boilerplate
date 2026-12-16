<script setup lang="ts">
import type { ConfigTarget, RestartMode, RestartResult, ServiceInstance } from '#shared/types/system-console'

const props = defineProps<{
  service: ConfigTarget
  mode: RestartMode
  /** The server to restart, for the "this server" mode. */
  instance: ServiceInstance | null
  /** How many servers of this kind are online now. */
  live: number
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  started: [result: RestartResult, instanceId: string | undefined]
}>()

const rpc = useRpc()
const notify = useNotify()

const reason = ref('')
const touched = ref(false)
const saving = ref(false)
const problem = ref('')
const reasonError = computed(() => touched.value ? reasonIssue(reason.value) : null)

const impact = computed(() => restartImpact({
  service: props.service,
  mode: props.mode,
  live: props.live,
  targetIsCurrent: props.mode === 'single' && !!props.instance?.current
}))
const title = computed(() => props.mode === 'single'
  ? `Restart ${props.instance?.hostname ?? 'this server'}?`
  : props.mode === 'rolling' ? `Restart all ${SERVICE_LABELS[props.service]} servers, one by one?` : `Restart all ${SERVICE_LABELS[props.service]} servers at once?`)

watch(open, (isOpen) => {
  if (!isOpen) return
  reason.value = ''
  touched.value = false
  problem.value = ''
})

async function submit() {
  touched.value = true
  if (saving.value || reasonIssue(reason.value)) return
  if (props.mode === 'single' && !props.instance) return
  saving.value = true
  problem.value = ''
  try {
    const instanceId = props.mode === 'single' ? props.instance?.id : undefined
    const result = await rpc.call('system.restart', {
      service: props.service,
      mode: props.mode,
      ...(instanceId ? { instanceId } : {}),
      reason: reason.value
    })
    open.value = false
    emit('started', result, instanceId)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    if (info.status === 409 || info.status === 404) problem.value = info.message
    else notify.error(error, 'Could not restart')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    description="Check what people will notice, then say why."
    :dismissible="!saving"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UAlert
          :color="impact.level"
          variant="subtle"
          :icon="impact.level === 'warning' ? 'i-lucide-triangle-alert' : 'i-lucide-info'"
          title="What people will notice"
        >
          <template #description>
            <ul class="mt-1 flex list-disc flex-col gap-1 pl-4">
              <li v-for="line in impact.lines" :key="line">
                {{ line }}
              </li>
            </ul>
          </template>
        </UAlert>

        <UFormField
          label="Reason"
          required
          help="Kept in the audit trail."
          :error="reasonError ?? undefined"
        >
          <UTextarea
            v-model="reason"
            :rows="2"
            :maxlength="500"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>

        <UAlert
          v-if="problem"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-x"
          :description="problem"
          role="alert"
        />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p class="text-xs text-muted">
          You may be asked to verify it is you.
        </p>
        <div class="flex justify-end gap-2">
          <UButton
            label="Cancel"
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="open = false"
          />
          <UButton
            label="Restart"
            icon="i-lucide-rotate-cw"
            :color="impact.level === 'warning' ? 'error' : 'primary'"
            :loading="saving"
            @click="submit"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
