<script setup lang="ts">
import { activityProblem, cancelReasonIssue, isPlanProblem } from '~/utils/system-activities'
import type { ScheduledActivity } from '#shared/types/schedule'

const props = defineProps<{
  activity: ScheduledActivity | null
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  done: [activity: ScheduledActivity]
  stale: []
}>()

const rpc = useRpc()
const notify = useNotify()

const reason = ref('')
const touched = ref(false)
const saving = ref(false)
const problem = ref('')
const reasonError = computed(() => touched.value ? cancelReasonIssue(reason.value) : null)

watch(() => [open.value, props.activity?.id] as const, ([isOpen]) => {
  if (!isOpen) return
  reason.value = ''
  touched.value = false
  problem.value = ''
}, { immediate: true })

async function submit() {
  const target = props.activity
  touched.value = true
  if (!target || saving.value || cancelReasonIssue(reason.value)) return
  saving.value = true
  problem.value = ''
  try {
    const result = await rpc.call('system.activityCancel', { id: target.id, reason: reason.value })
    open.value = false
    emit('done', result)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    if (isPlanProblem(info)) {
      problem.value = activityProblem(info)
      if (info.status === 409 || info.status === 404) emit('stale')
    } else {
      notify.error(error, 'Could not cancel')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`Cancel ${activity?.title ?? 'this activity'}?`"
    description="Nothing will happen at the planned time."
    :dismissible="!saving"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <p class="text-sm text-muted">
          Everyone who was told is told that it is cancelled and that nothing changes for them.
        </p>
        <UFormField
          label="Why is it cancelled?"
          required
          help="Kept in the history and the audit trail. People do not see it."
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
            label="Keep it"
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="open = false"
          />
          <UButton
            label="Cancel the activity"
            color="error"
            :loading="saving"
            @click="submit"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
