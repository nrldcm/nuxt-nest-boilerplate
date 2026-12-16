<script setup lang="ts">
import type { ConfigTarget, ConfigVersion, ConfigVersionStatus } from '#shared/types/system-console'

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { me } = useAuth()
const { data: consoleStatus, refresh: refreshStatus } = useSystemConsole()

const canWrite = computed(() => can('system:config:write'))
const service = computed<ConfigTarget>(() => route.query.service === 'web' ? 'web' : 'api')
const statusFilter = ref<'all' | ConfigVersionStatus>('all')
const statusItems = [
  { label: 'All versions', value: 'all' },
  { label: STATUS_LABELS.applied, value: 'applied' },
  { label: STATUS_LABELS.pending, value: 'pending' },
  { label: STATUS_LABELS.rejected, value: 'rejected' },
  { label: STATUS_LABELS.superseded, value: 'superseded' }
]

const listInput = computed(() => ({
  service: service.value,
  ...(statusFilter.value === 'all' ? {} : { status: statusFilter.value }),
  limit: 20
}))
const first = useRpcData('system.versions', listInput, { key: 'system-versions', keepPrevious: false })
const waiting = useRpcData('system.versions', () => ({ service: service.value, status: 'pending' as const, limit: 50 }), { key: 'system-versions-pending', keepPrevious: false })

/** Older pages loaded with "Load older", after the first page. */
const older = ref<ConfigVersion[]>([])
const nextBefore = ref<number | null>(null)
const loadingMore = ref(false)
const moreFailed = ref(false)

watch(() => first.data.value, (page) => {
  older.value = []
  nextBefore.value = page?.nextBefore ?? null
  moreFailed.value = false
}, { immediate: true })

const versions = computed(() => [...(first.data.value?.items ?? []), ...older.value])
const pendingVersions = computed(() => waiting.data.value?.items ?? [])
const otherPending = computed(() => consoleStatus.value?.pending.filter(entry => entry.service !== service.value).length ?? 0)

async function loadMore() {
  if (nextBefore.value === null || loadingMore.value) return
  loadingMore.value = true
  moreFailed.value = false
  try {
    const page = await rpc.call('system.versions', { ...listInput.value, before: nextBefore.value })
    older.value = [...older.value, ...page.items]
    nextBefore.value = page.nextBefore
  } catch {
    moreFailed.value = true
  } finally {
    loadingMore.value = false
  }
}

function setService(next: ConfigTarget) {
  if (next === service.value) return
  void router.replace({ query: { service: next === 'api' ? undefined : next } })
}

async function refreshAll() {
  await Promise.all([first.refresh(), waiting.refresh(), refreshStatus()])
}

/* ----- compare, restore, approve, reject */

const previewOpen = ref(false)
const previewMode = ref<'compare' | 'restore'>('compare')
const previewVersion = ref<ConfigVersion | null>(null)
const decisionOpen = ref(false)
const decisionMode = ref<'approve' | 'reject'>('approve')
const decisionVersion = ref<ConfigVersion | null>(null)

function preview(version: ConfigVersion, mode: 'compare' | 'restore') {
  previewVersion.value = version
  previewMode.value = mode
  previewOpen.value = true
}

function decide(version: ConfigVersion, mode: 'approve' | 'reject') {
  decisionVersion.value = version
  decisionMode.value = mode
  decisionOpen.value = true
}

async function restored(version: ConfigVersion) {
  if (version.status === 'pending') notify.success('Sent for approval', `Version ${version.version} applies when another person approves it.`)
  else notify.success('Restored', `Version ${version.version} is applied. Some settings apply after a restart.`)
  await refreshAll()
}

async function decided(version: ConfigVersion) {
  notify.success(version.status === 'applied' ? 'Approved' : 'Rejected', `Version ${version.version} is ${version.status === 'applied' ? 'applied' : 'rejected'}.`)
  await refreshAll()
}
</script>

<template>
  <div class="flex flex-col gap-4 sm:gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Which server" class="flex gap-1">
        <UButton
          v-for="target in (['api', 'web'] as ConfigTarget[])"
          :key="target"
          :label="`${SERVICE_LABELS[target]} server`"
          color="neutral"
          :variant="service === target ? 'soft' : 'outline'"
          :aria-pressed="service === target"
          @click="setService(target)"
        />
      </div>
      <USelect
        v-model="statusFilter"
        :items="statusItems"
        aria-label="Show versions with status"
        class="w-full sm:w-56"
      />
    </div>

    <UAlert
      v-if="otherPending > 0"
      color="info"
      variant="subtle"
      icon="i-lucide-users"
      :description="`${otherPending} ${otherPending === 1 ? 'change waits' : 'changes wait'} for approval on the ${service === 'api' ? 'Web' : 'API'} server.`"
    />

    <DataRegion
      v-if="statusFilter !== 'pending' && (waiting.loading.value || pendingVersions.length > 0 || waiting.error.value)"
      label="changes waiting for approval"
      :announce="false"
      :loading="waiting.loading.value"
      :refreshing="waiting.refreshing.value"
      :error="waiting.error.value"
      @retry="waiting.refresh()"
    >
      <template #skeleton>
        <SkeletonList :rows="1" :lines="3" />
      </template>
      <section aria-labelledby="waiting-title" class="flex flex-col gap-2">
        <h2 id="waiting-title" class="text-sm font-semibold text-highlighted">
          Waiting for approval ({{ pendingVersions.length }})
        </h2>
        <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg bg-warning/5 ring ring-warning/40">
          <li v-for="version in pendingVersions" :key="version.id">
            <SystemVersionCard
              :version="version"
              :can-write="canWrite"
              :me="me?.id"
              @approve="decide(version, 'approve')"
              @reject="decide(version, 'reject')"
            />
          </li>
        </ul>
      </section>
    </DataRegion>

    <DataRegion
      label="history"
      :loading="first.loading.value"
      :refreshing="first.refreshing.value"
      :error="first.error.value"
      :empty="versions.length === 0"
      empty-title="No changes yet"
      empty-text="Saved changes show up here with who made them, when and why."
      empty-icon="i-lucide-history"
      @retry="first.refresh()"
    >
      <template #skeleton>
        <SkeletonList :rows="4" :lines="3" />
      </template>

      <section aria-labelledby="history-title" class="flex flex-col gap-2">
        <h2 id="history-title" class="text-sm font-semibold text-highlighted">
          History, newest first
        </h2>
        <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default">
          <li v-for="version in versions" :key="version.id">
            <SystemVersionCard
              :version="version"
              :can-write="canWrite"
              :me="me?.id"
              @compare="preview(version, 'compare')"
              @restore="preview(version, 'restore')"
              @approve="decide(version, 'approve')"
              @reject="decide(version, 'reject')"
            />
          </li>
        </ul>
        <div v-if="nextBefore !== null" class="flex flex-col items-center gap-2">
          <p v-if="moreFailed" class="text-sm text-error" role="alert">
            Could not load older versions.
          </p>
          <UButton
            :label="moreFailed ? 'Try again' : 'Load older versions'"
            color="neutral"
            variant="outline"
            :loading="loadingMore"
            @click="loadMore"
          />
        </div>
      </section>
    </DataRegion>

    <SystemPreviewModal
      v-model:open="previewOpen"
      :version="previewVersion"
      :mode="previewMode"
      @restore="previewMode = 'restore'"
      @restored="restored"
    />
    <SystemDecisionModal
      v-model:open="decisionOpen"
      :version="decisionVersion"
      :mode="decisionMode"
      @done="decided"
      @stale="refreshAll"
    />
  </div>
</template>
