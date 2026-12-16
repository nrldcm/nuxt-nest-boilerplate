<script setup lang="ts">
import type { RecoveryRequestView } from '#shared/types/api'

definePageMeta({ permission: 'users:reset-mfa' })
useSeoMeta({ title: 'Recovery requests' })

const rpc = useRpc()
const notify = useNotify()

const page = ref(1)
const limit = 10
const filter = ref<'open' | 'all'>('open')
const input = computed(() => ({ page: page.value, limit, ...(filter.value === 'open' ? { status: 'open' as const } : {}) }))
const { data, error, refresh, loading, refreshing } = await useRpcData('recovery.list', input, { key: 'recovery-requests' })

watch(filter, () => {
  page.value = 1
})

const target = ref<RecoveryRequestView | null>(null)
const mode = ref<'approve' | 'reject' | null>(null)
const busy = ref(false)
const problem = ref('')
const open = computed({
  get: () => mode.value !== null,
  set: (value: boolean) => {
    if (!value) mode.value = null
  }
})

const STATUS_COLORS = { open: 'warning', approved: 'success', rejected: 'neutral', expired: 'neutral' } as const

function begin(request: RecoveryRequestView, next: 'approve' | 'reject') {
  target.value = request
  mode.value = next
  problem.value = ''
}

async function submit() {
  if (busy.value) return
  if (!target.value || !mode.value) return
  busy.value = true
  problem.value = ''
  try {
    if (mode.value === 'approve') await rpc.call('recovery.approve', { id: target.value.id })
    else await rpc.call('recovery.reject', { id: target.value.id })
    notify.success(mode.value === 'approve' ? 'Two-step verification reset' : 'Request rejected', `${target.value.email} was told.`)
    mode.value = null
    await refresh()
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    problem.value = info.status === 409 ? 'This request was already decided.' : info.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <PageShell id="recovery-requests" title="Recovery requests">
    <p class="text-sm text-muted">
      People who lost every way to verify their sign-in. Approving removes all their two-step methods and signs them out everywhere.
    </p>
    <div>
      <USelect
        v-model="filter"
        :items="[{ label: 'Waiting for a decision', value: 'open' }, { label: 'All requests', value: 'all' }]"
        class="w-60"
        aria-label="Filter requests"
      />
    </div>

    <DataRegion
      label="recovery requests"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-life-buoy"
      empty-title="No recovery requests"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonList :rows="3" :lines="3" trailing="buttons" />
      </template>

      <ul class="flex flex-col divide-y divide-default rounded-lg ring ring-default">
        <li v-for="request in data?.items" :key="request.id" class="flex flex-col gap-2 p-3">
          <div class="flex flex-wrap items-center gap-3">
            <div class="min-w-0 flex-1">
              <p class="flex items-center gap-2 truncate text-sm font-medium text-highlighted">
                {{ fullName(request) }}
                <UBadge
                  :color="STATUS_COLORS[request.status]"
                  variant="subtle"
                  size="sm"
                  class="capitalize"
                >
                  {{ request.status }}
                </UBadge>
              </p>
              <p class="truncate text-xs text-muted">
                {{ request.email }} · asked <time :datetime="request.createdAt" :title="exactTime(request.createdAt)">{{ relativeTime(request.createdAt) }}</time>
              </p>
            </div>
            <div v-if="request.status === 'open'" class="flex gap-2">
              <UButton
                label="Approve"
                icon="i-lucide-check"
                size="sm"
                @click="begin(request, 'approve')"
              />
              <UButton
                label="Reject"
                icon="i-lucide-x"
                color="error"
                variant="subtle"
                size="sm"
                @click="begin(request, 'reject')"
              />
            </div>
          </div>
          <blockquote class="border-l-2 border-accented pl-3 text-sm whitespace-pre-line text-default">
            {{ request.reason }}
          </blockquote>
        </li>
      </ul>

      <PaginationBar
        :page="page"
        :limit="limit"
        :total="data?.total ?? 0"
        @update:page="page = $event"
      />
    </DataRegion>

    <ConfirmModal
      v-model:open="open"
      :title="mode === 'approve' ? 'Reset two-step verification?' : 'Reject this request?'"
      :confirm-label="mode === 'approve' ? 'Approve and reset' : 'Reject request'"
      :color="mode === 'approve' ? 'warning' : 'error'"
      :loading="busy"
      @confirm="submit"
    >
      <div class="flex flex-col gap-3">
        <UAlert
          v-if="problem"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-x"
          :description="problem"
          role="alert"
        />
        <p v-if="mode === 'approve'" class="text-sm text-muted">
          Only approve this if you are sure the request is really from {{ target?.email }}. All their verification methods are removed and every session ends. You will be asked to confirm it is you.
        </p>
        <p v-else class="text-sm text-muted">
          {{ target?.email }} stays locked out of two-step verification and is told the request was declined.
        </p>
      </div>
    </ConfirmModal>
  </PageShell>
</template>
