<script setup lang="ts">
import type { ConfigVersion } from '#shared/types/system-console'

const props = defineProps<{
  version: ConfigVersion | null
  mode: 'approve' | 'reject'
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  done: [version: ConfigVersion]
  stale: []
}>()

const rpc = useRpc()
const notify = useNotify()

const reason = ref('')
const touched = ref(false)
const saving = ref(false)
const problem = ref('')
const reasonError = computed(() => props.mode === 'reject' && touched.value ? reasonIssue(reason.value) : null)

watch(() => [open.value, props.version?.id] as const, ([isOpen]) => {
  if (!isOpen) return
  reason.value = ''
  touched.value = false
  problem.value = ''
}, { immediate: true })

async function submit() {
  const target = props.version
  touched.value = true
  if (!target || saving.value) return
  if (props.mode === 'reject' && reasonIssue(reason.value)) return
  saving.value = true
  problem.value = ''
  try {
    const result = props.mode === 'approve'
      ? await rpc.call('system.versionApprove', { id: target.id })
      : await rpc.call('system.versionReject', { id: target.id, reason: reason.value })
    open.value = false
    emit('done', result)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    if (info.status === 409) {
      problem.value = info.message
      emit('stale')
    } else if (info.status === 403 || info.status === 400) {
      problem.value = info.message
    } else {
      notify.error(error, props.mode === 'approve' ? 'Could not approve' : 'Could not reject')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`${mode === 'approve' ? 'Approve' : 'Reject'} version ${version?.version ?? ''}`"
    :description="mode === 'approve' ? 'The change applies as soon as you approve it.' : 'The change is dropped and nothing is applied.'"
    :dismissible="!saving"
  >
    <template #body>
      <div v-if="version" class="flex flex-col gap-4">
        <p class="text-sm text-muted">
          Proposed by <span class="text-default">{{ version.createdBy?.name ?? 'Unknown' }}</span>
          on {{ formatDateTime(version.createdAt) }}: “{{ version.reason }}”
        </p>
        <SystemChangeList :changes="version.changes" label="Changes to approve" />
        <UFormField
          v-if="mode === 'reject'"
          label="Reason"
          required
          help="Kept in the history and the audit trail."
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
            :label="mode === 'approve' ? 'Approve' : 'Reject'"
            :color="mode === 'approve' ? 'primary' : 'error'"
            :loading="saving"
            @click="submit"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
