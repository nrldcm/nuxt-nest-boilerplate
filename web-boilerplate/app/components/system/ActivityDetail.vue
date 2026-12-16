<script setup lang="ts">
import { ACTIVITY_TYPE_INFO, CHANNEL_LABELS, IMPACT_LABELS, activityStatusInfo, activityWhen, approvalState, approvalText, audienceText, lengthText, reminderLabel, resultText } from '~/utils/system-activities'
import type { ScheduledActivity } from '#shared/types/schedule'

const props = defineProps<{
  activity: ScheduledActivity
  me?: string
}>()

defineEmits<{
  cancel: []
  approve: []
}>()

const status = computed(() => activityStatusInfo(props.activity.status))
const type = computed(() => ACTIVITY_TYPE_INFO[props.activity.type])
const approval = computed(() => approvalState(props.activity, props.me))
const note = computed(() => approvalText(props.activity, props.me))
const outcome = computed(() => resultText(props.activity))
const length = computed(() => lengthText(props.activity.startsAt, props.activity.endsAt))
const features = computed(() => (props.activity.payload.features ?? []).map(featureLabel))

const rows = computed(() => [
  { label: 'Kind', value: type.value.label },
  { label: 'When', value: `${activityWhen(props.activity)}${length.value ? `, lasts ${length.value}` : ''}` },
  { label: 'What people will notice', value: IMPACT_LABELS[props.activity.impact] },
  { label: 'Who is told', value: audienceText(props.activity.audience) },
  ...(features.value.length > 0 ? [{ label: 'Features turned off', value: features.value.join(', ') }] : []),
  ...(props.activity.affected.length > 0 ? [{ label: 'What is affected', value: props.activity.affected.join(', ') }] : []),
  ...(props.activity.message ? [{ label: 'Note for people', value: props.activity.message }] : []),
  { label: 'Messages', value: ['In the app', ...props.activity.channels.map(channel => CHANNEL_LABELS[channel])].join(', ') },
  { label: 'Reminders', value: props.activity.reminders.length > 0 ? props.activity.reminders.map(reminderLabel).join(', ') : 'None' },
  { label: 'Planned by', value: props.activity.createdBy?.name ?? 'Unknown' },
  ...(props.activity.startedAt ? [{ label: 'Started', value: formatDateTime(props.activity.startedAt) }] : []),
  ...(props.activity.endedAt ? [{ label: 'Finished', value: formatDateTime(props.activity.endedAt) }] : [])
])
</script>

<template>
  <section aria-labelledby="activity-detail-title" class="flex flex-col gap-4 rounded-lg p-4 ring ring-default" data-testid="activity-detail">
    <div class="flex flex-wrap items-center gap-2">
      <h2 id="activity-detail-title" class="text-base font-semibold text-highlighted">
        {{ activity.title }}
      </h2>
      <UBadge
        :label="status.label"
        :color="status.color"
        :icon="status.icon"
        variant="subtle"
      />
    </div>
    <p v-if="outcome" class="text-sm text-toned">
      {{ outcome }}
    </p>
    <p v-if="activity.status === 'failed' && activity.result?.reason" class="text-xs text-muted">
      Details: {{ activity.result.reason }}
    </p>
    <UAlert
      v-if="activity.status !== 'scheduled'"
      color="neutral"
      variant="subtle"
      icon="i-lucide-lock"
      description="It can no longer be changed."
    />
    <p v-if="note" class="flex items-start gap-1.5 text-sm text-muted">
      <UIcon name="i-lucide-info" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{{ note }}</span>
    </p>
    <dl class="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[12rem_1fr]">
      <template v-for="row in rows" :key="row.label">
        <dt class="text-sm text-muted">
          {{ row.label }}
        </dt>
        <dd class="break-words text-sm text-highlighted">
          {{ row.value }}
        </dd>
      </template>
    </dl>
    <div v-if="approval === 'can_approve' || activity.status === 'scheduled'" class="flex flex-wrap gap-2">
      <UButton
        v-if="approval === 'can_approve'"
        label="Approve"
        icon="i-lucide-check"
        @click="$emit('approve')"
      />
      <UButton
        v-if="activity.status === 'scheduled'"
        label="Cancel it"
        icon="i-lucide-circle-slash"
        color="error"
        variant="outline"
        @click="$emit('cancel')"
      />
    </div>
  </section>
</template>
