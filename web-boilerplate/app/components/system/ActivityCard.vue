<script setup lang="ts">
import { ACTIVITY_TYPE_INFO, IMPACT_LABELS, activityStatusInfo, activityWhen, approvalState, approvalText, audienceText, canChange, lengthText, resultText } from '~/utils/system-activities'
import type { ScheduledActivity } from '#shared/types/schedule'

const props = defineProps<{
  activity: ScheduledActivity
  /** The signed-in person, so a plan they made cannot be approved by them. */
  me?: string
}>()

defineEmits<{
  cancel: []
  approve: []
}>()

const titleId = computed(() => `activity-${props.activity.id}`)
const status = computed(() => activityStatusInfo(props.activity.status))
const type = computed(() => ACTIVITY_TYPE_INFO[props.activity.type])
const approval = computed(() => approvalState(props.activity, props.me))
const note = computed(() => approvalText(props.activity, props.me))
const outcome = computed(() => resultText(props.activity))
const length = computed(() => lengthText(props.activity.startsAt, props.activity.endsAt))
const changeable = computed(() => canChange(props.activity))
</script>

<template>
  <article :aria-labelledby="titleId" class="flex flex-col gap-3 p-3 sm:p-4" data-testid="activity-card">
    <div class="flex min-w-0 gap-3">
      <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-elevated text-muted">
        <UIcon :name="type.icon" class="size-5" aria-hidden="true" />
      </span>
      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 :id="titleId" class="min-w-0 break-words text-sm font-semibold text-highlighted">
            <NuxtLink :to="`/system/activities/${activity.id}`" class="hover:underline focus-visible:underline">
              {{ activity.title }}
            </NuxtLink>
          </h3>
          <UBadge
            :label="status.label"
            :color="status.color"
            :icon="status.icon"
            variant="subtle"
            size="sm"
            data-testid="activity-status"
          />
          <UBadge
            :label="type.label"
            color="neutral"
            variant="outline"
            size="sm"
          />
        </div>

        <p class="text-sm text-toned">
          <span class="sr-only">When: </span>{{ activityWhen(activity) }}<template v-if="length">
            · lasts {{ length }}
          </template>
        </p>
        <p class="text-xs text-muted">
          {{ IMPACT_LABELS[activity.impact] }} · Told: {{ audienceText(activity.audience) }}
          <template v-if="activity.createdBy">
            · Planned by {{ activity.createdBy.name }}
          </template>
        </p>
        <p v-if="outcome" class="text-xs text-muted">
          {{ outcome }}
        </p>
        <p v-if="note" class="flex items-start gap-1.5 text-xs text-muted" data-testid="activity-approval">
          <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ note }}</span>
        </p>
        <p v-else-if="approval === 'approved'" class="text-xs text-muted">
          {{ approvalText(activity, me) }}
        </p>
      </div>
    </div>

    <div class="flex flex-wrap gap-2 sm:pl-12">
      <UButton
        :label="changeable ? 'Edit' : 'View'"
        :icon="changeable ? 'i-lucide-pencil' : 'i-lucide-eye'"
        :to="`/system/activities/${activity.id}`"
        color="neutral"
        variant="outline"
        size="sm"
        :aria-label="`${changeable ? 'Edit' : 'View'} ${activity.title}`"
      />
      <UButton
        v-if="approval === 'can_approve'"
        label="Approve"
        icon="i-lucide-check"
        size="sm"
        :aria-label="`Approve ${activity.title}`"
        @click="$emit('approve')"
      />
      <UButton
        v-if="changeable"
        label="Cancel it"
        icon="i-lucide-circle-slash"
        color="error"
        variant="outline"
        size="sm"
        :aria-label="`Cancel ${activity.title}`"
        @click="$emit('cancel')"
      />
    </div>
  </article>
</template>
