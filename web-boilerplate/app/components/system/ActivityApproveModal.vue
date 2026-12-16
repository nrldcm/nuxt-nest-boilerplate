<script setup lang="ts">
import { activityProblem, activityWhen, isPlanProblem } from '~/utils/system-activities'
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
const saving = ref(false)
const problem = ref('')

watch(() => [open.value, props.activity?.id] as const, ([isOpen]) => {
  if (isOpen) problem.value = ''
}, { immediate: true })

async function submit() {
  const target = props.activity
  if (!target || saving.value) return
  saving.value = true
  problem.value = ''
  try {
    const result = await rpc.call('system.activityApprove', { id: target.id })
    open.value = false
    emit('done', result)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    if (isPlanProblem(info)) {
      problem.value = activityProblem(info)
      if (info.status === 409) emit('stale')
    } else {
      notify.error(error, 'Could not approve')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`Approve ${activity?.title ?? 'this activity'}?`"
    description="People are told as soon as you approve it."
    :dismissible="!saving"
  >
    <template #body>
      <div v-if="activity" class="flex flex-col gap-3">
        <p class="text-sm text-muted">
          Planned by <span class="text-default">{{ activity.createdBy?.name ?? 'someone' }}</span>
          for <span class="text-default">{{ activityWhen(activity) }}</span>.
        </p>
        <p class="text-sm text-muted">
          It goes ahead at that time by itself. If nobody approves it before then, it does not run.
        </p>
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
            label="Not now"
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="open = false"
          />
          <UButton
            label="Approve"
            icon="i-lucide-check"
            :loading="saving"
            @click="submit"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
