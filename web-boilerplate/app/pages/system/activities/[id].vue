<script setup lang="ts">
import type { ScheduledActivity } from '#shared/types/schedule'

import { approvalState, approvalText, canChange } from '~/utils/system-activities'

definePageMeta({ permission: 'system:schedule' })

const route = useRoute()
const notify = useNotify()
const { me } = useAuth()

const id = computed(() => String(route.params.id ?? ''))
const valid = computed(() => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.value))
const { data, loading, refreshing, error, refresh } = useRpcData('system.activity', () => ({ id: id.value }), { key: 'system-activity', keepPrevious: false, enabled: valid })

const activity = computed(() => data.value)
useSeoMeta({ title: () => activity.value?.title ?? 'Planned activity' })

const editable = computed(() => !!activity.value && canChange(activity.value))
const cancelOpen = ref(false)
const approveOpen = ref(false)

async function saved() {
  await navigateTo('/system/activities')
}

async function cancelled(result: ScheduledActivity) {
  notify.success('Cancelled', `${result.title} is cancelled. People who were told have been told that nothing changes.`)
  await navigateTo('/system/activities')
}

async function approved(result: ScheduledActivity) {
  notify.success('Approved', `${result.title} is approved. People have been told.`)
  await refresh()
}
</script>

<template>
  <PageShell id="system-activity" title="System console">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-6xl">
      <SystemTabs />
      <div>
        <UButton
          label="All planned activities"
          icon="i-lucide-arrow-left"
          to="/system/activities"
          color="neutral"
          variant="link"
          class="px-0"
        />
      </div>

      <DataRegion
        label="the activity"
        :loading="valid && loading"
        :refreshing="refreshing"
        :error="valid ? error : { statusCode: 404, message: 'That activity does not exist.' }"
        @retry="refresh()"
      >
        <template #skeleton>
          <SkeletonForm :sections="[4, 3]" />
        </template>

        <template v-if="activity">
          <div v-if="editable" class="flex flex-wrap items-center gap-2">
            <p v-if="approvalText(activity, me?.id)" class="w-full text-sm text-muted">
              {{ approvalText(activity, me?.id) }}
            </p>
            <UButton
              label="Cancel this activity"
              icon="i-lucide-circle-slash"
              color="error"
              variant="outline"
              size="sm"
              @click="cancelOpen = true"
            />
            <UButton
              v-if="approvalState(activity, me?.id) === 'can_approve'"
              label="Approve"
              icon="i-lucide-check"
              size="sm"
              @click="approveOpen = true"
            />
          </div>
          <SystemActivityForm
            v-if="editable"
            :key="`${activity.id}-${activity.revision}`"
            :activity="activity"
            @saved="saved"
            @stale="refresh()"
          />
          <template v-else>
            <SystemActivityDetail
              :activity="activity"
              :me="me?.id"
              @cancel="cancelOpen = true"
              @approve="approveOpen = true"
            />
          </template>
          <SystemActivityCancelModal
            v-model:open="cancelOpen"
            :activity="activity"
            @done="cancelled"
            @stale="refresh()"
          />
          <SystemActivityApproveModal
            v-model:open="approveOpen"
            :activity="activity"
            @done="approved"
            @stale="refresh()"
          />
        </template>
      </DataRegion>
    </div>
  </PageShell>
</template>
