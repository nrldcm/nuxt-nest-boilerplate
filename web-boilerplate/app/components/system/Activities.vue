<script setup lang="ts">
import { mergeActivities, totalActivities } from '~/utils/system-activities'
import type { ActivityStatus, ScheduledActivity } from '#shared/types/schedule'
import type { ActivityTab } from '~/utils/system-activities'

const notify = useNotify()
const { me } = useAuth()

const tab = ref<ActivityTab>('upcoming')
const pastFilter = ref<'all' | ActivityStatus>('all')
const pastItems = [
  { label: 'Everything that is over', value: 'all' },
  { label: 'Done', value: 'completed' },
  { label: 'Cancelled', value: 'cancelled' },
  { label: 'Did not run', value: 'failed' }
]
const PAGE = 20
const MAX_SHOWN = 100
const shown = ref(PAGE)

watch([tab, pastFilter], () => {
  shown.value = PAGE
})

const upcomingNow = useRpcData('system.activities', { status: 'in_progress', order: 'asc', limit: 50 }, { key: 'activities-in-progress', enabled: () => tab.value === 'upcoming' })
const upcomingNext = useRpcData('system.activities', { status: 'scheduled', order: 'asc', limit: MAX_SHOWN }, { key: 'activities-scheduled', enabled: () => tab.value === 'upcoming' })
const pastQuery = (status: ActivityStatus) => () => ({ status, order: 'desc' as const, limit: shown.value })
const pastEnabled = (status: ActivityStatus) => () => tab.value === 'past' && (pastFilter.value === 'all' || pastFilter.value === status)
const pastDone = useRpcData('system.activities', pastQuery('completed'), { key: 'activities-completed', enabled: pastEnabled('completed') })
const pastCancelled = useRpcData('system.activities', pastQuery('cancelled'), { key: 'activities-cancelled', enabled: pastEnabled('cancelled') })
const pastFailed = useRpcData('system.activities', pastQuery('failed'), { key: 'activities-failed', enabled: pastEnabled('failed') })

const sources = computed(() => tab.value === 'upcoming'
  ? [upcomingNow, upcomingNext]
  : [
      ...(pastFilter.value === 'all' || pastFilter.value === 'completed' ? [pastDone] : []),
      ...(pastFilter.value === 'all' || pastFilter.value === 'cancelled' ? [pastCancelled] : []),
      ...(pastFilter.value === 'all' || pastFilter.value === 'failed' ? [pastFailed] : [])
    ])
const pages = computed(() => sources.value.map(source => source.data.value))
const items = computed(() => mergeActivities(pages.value, tab.value === 'upcoming' ? 'asc' : 'desc', tab.value === 'upcoming' ? MAX_SHOWN : shown.value))
const total = computed(() => totalActivities(pages.value))
const loading = computed(() => sources.value.some(source => source.loading.value))
const refreshing = computed(() => sources.value.some(source => source.refreshing.value))
const error = computed(() => sources.value.map(source => source.error.value).find(Boolean) ?? null)
const notSetUp = computed(() => !!error.value && describeError(error.value).errorCode === 'schedule_unavailable')
const hasMore = computed(() => tab.value === 'past' && total.value > items.value.length && shown.value < MAX_SHOWN)

function refreshAll() {
  return Promise.all(sources.value.map(source => source.refresh()))
}

const cancelling = ref<ScheduledActivity | null>(null)
const cancelOpen = ref(false)
const approving = ref<ScheduledActivity | null>(null)
const approveOpen = ref(false)

function askCancel(activity: ScheduledActivity) {
  cancelling.value = activity
  cancelOpen.value = true
}

function askApprove(activity: ScheduledActivity) {
  approving.value = activity
  approveOpen.value = true
}

async function cancelled(activity: ScheduledActivity) {
  notify.success('Cancelled', `${activity.title} is cancelled. People who were told have been told that nothing changes.`)
  await refreshAll()
}

async function approved(activity: ScheduledActivity) {
  notify.success('Approved', `${activity.title} is approved. People have been told.`)
  await refreshAll()
}

function loadMore() {
  shown.value = Math.min(shown.value + PAGE, MAX_SHOWN)
}
</script>

<template>
  <div class="flex flex-col gap-4 sm:gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Which activities" class="flex gap-1">
        <UButton
          label="Upcoming"
          color="neutral"
          :variant="tab === 'upcoming' ? 'soft' : 'outline'"
          :aria-pressed="tab === 'upcoming'"
          @click="tab = 'upcoming'"
        />
        <UButton
          label="Past"
          color="neutral"
          :variant="tab === 'past' ? 'soft' : 'outline'"
          :aria-pressed="tab === 'past'"
          @click="tab = 'past'"
        />
      </div>
      <div class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
        <USelect
          v-if="tab === 'past'"
          v-model="pastFilter"
          :items="pastItems"
          aria-label="Show activities that are"
          class="w-full sm:w-56"
        />
        <UButton
          label="Plan an activity"
          icon="i-lucide-plus"
          to="/system/activities/new"
        />
      </div>
    </div>

    <UAlert
      v-if="notSetUp"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="Planned activities are not ready yet"
      description="They are not set up on this server yet. Ask whoever runs the server to finish the setup, then reload this page."
    />

    <DataRegion
      v-else
      :label="tab === 'upcoming' ? 'upcoming activities' : 'past activities'"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="items.length === 0"
      :empty-title="tab === 'upcoming' ? 'Nothing is planned' : 'Nothing here yet'"
      :empty-text="tab === 'upcoming' ? 'Plan a restart, maintenance or a notice, and people are told ahead of time.' : 'Activities that are done, cancelled or did not run show up here.'"
      empty-icon="i-lucide-calendar-clock"
      @retry="refreshAll()"
    >
      <template #skeleton>
        <SkeletonList :rows="4" :lines="3" leading="icon" />
      </template>

      <section :aria-label="tab === 'upcoming' ? 'Upcoming activities' : 'Past activities'" class="flex flex-col gap-2">
        <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default">
          <li v-for="activity in items" :key="activity.id">
            <SystemActivityCard
              :activity="activity"
              :me="me?.id"
              @cancel="askCancel(activity)"
              @approve="askApprove(activity)"
            />
          </li>
        </ul>
        <div v-if="hasMore" class="flex justify-center">
          <UButton
            label="Show more"
            color="neutral"
            variant="outline"
            @click="loadMore"
          />
        </div>
      </section>
    </DataRegion>

    <SystemActivityCancelModal
      v-model:open="cancelOpen"
      :activity="cancelling"
      @done="cancelled"
      @stale="refreshAll"
    />
    <SystemActivityApproveModal
      v-model:open="approveOpen"
      :activity="approving"
      @done="approved"
      @stale="refreshAll"
    />
  </div>
</template>
