<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { AuditLog } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'audit-logs:read' })
useSeoMeta({ title: 'Request logs' })

const linked = useRoute().query
// A saved link from before the pages moved can carry its filters.
const fromLink = (name: string, fallback = '') => {
  const value = linked[name]
  return typeof value === 'string' ? value : fallback
}

const UButton = resolveComponent('UButton')
const StatusBadge = resolveComponent('StatusBadge')

const filters = reactive({
  method: fromLink('method', 'all'),
  statusClass: fromLink('statusClass', 'all'),
  path: fromLink('path'),
  ip: fromLink('ip'),
  requestId: fromLink('requestId'),
  userId: fromLink('userId'),
  minDurationMs: fromLink('minDurationMs'),
  from: '',
  to: ''
})
const debounced = refDebounced(computed(() => JSON.stringify(filters)), 400)
const page = ref(1)
const limit = 25

const range = computed(() => {
  const f = JSON.parse(debounced.value) as typeof filters
  return {
    ...(toIso(f.from) ? { from: toIso(f.from) } : {}),
    ...(toIso(f.to) ? { to: toIso(f.to) } : {})
  }
})

const input = computed(() => {
  const f = JSON.parse(debounced.value) as typeof filters
  const min = Number(f.minDurationMs)
  return {
    page: page.value,
    limit,
    ...range.value,
    ...(f.method !== 'all' ? { method: f.method as 'GET' } : {}),
    ...(f.statusClass !== 'all' ? { statusClass: f.statusClass as '2xx' } : {}),
    ...(f.path.trim() ? { path: f.path.trim() } : {}),
    ...(f.ip.trim() ? { ip: f.ip.trim() } : {}),
    ...(f.requestId.trim() ? { requestId: f.requestId.trim() } : {}),
    ...(/^[0-9a-f-]{36}$/i.test(f.userId.trim()) ? { userId: f.userId.trim() } : {}),
    ...(f.minDurationMs.trim() && Number.isInteger(min) && min >= 0 ? { minDurationMs: min } : {})
  }
})

const { data, status, error, refresh, loading, refreshing } = await useRpcData('auditLogs.list', input, { key: 'request-logs' })
const { data: kept } = await useRpcData('auditLogs.retention', {}, { key: 'request-logs-retention' })
const { data: summary, error: summaryError, refresh: refreshSummary, loading: summaryLoading, refreshing: summaryRefreshing } = await useRpcData('auditLogs.summary', range, { key: 'audit-summary' })

watch(debounced, () => {
  page.value = 1
})

function reset() {
  Object.assign(filters, { method: 'all', statusClass: 'all', path: '', ip: '', requestId: '', userId: '', minDurationMs: '', from: '', to: '' })
}

const statusClassData = computed(() => (summary.value?.byStatusClass ?? []).map(i => ({ label: i.key, count: i.count })))
const statusCodeData = computed(() => (summary.value?.byStatusCode ?? []).slice(0, 8).map(i => ({ label: i.key, count: i.count })))
const methodData = computed(() => (summary.value?.byMethod ?? []).map(i => ({ label: i.key, count: i.count })))

const selected = ref<AuditLog | null>(null)
const drawerOpen = computed({
  get: () => !!selected.value,
  set: (value) => {
    if (!value) selected.value = null
  }
})

const skeletonColumns: SkeletonColumn[] = [
  { label: 'When' },
  { label: 'Request', kind: 'person' },
  { label: 'Status', kind: 'badge' },
  { label: 'Duration', kind: 'short' },
  { label: 'IP', kind: 'short' },
  { kind: 'actions' }
]

const columns: TableColumn<AuditLog>[] = [
  {
    accessorKey: 'createdAt',
    header: 'When',
    cell: ({ row }) => formatDateTime(row.original.createdAt)
  },
  {
    id: 'request',
    header: 'Request',
    cell: ({ row }) => h('div', { class: 'min-w-0' }, [
      h('p', { class: 'text-sm font-mono truncate' }, `${row.original.method} ${row.original.path}`),
      h('p', { class: 'text-xs text-muted truncate font-mono' }, row.original.route ?? '')
    ])
  },
  {
    accessorKey: 'statusCode',
    header: 'Status',
    cell: ({ row }) => h(StatusBadge, { value: row.original.statusCode, kind: 'http' })
  },
  {
    accessorKey: 'durationMs',
    header: 'Duration',
    cell: ({ row }) => `${row.original.durationMs} ms`
  },
  { accessorKey: 'ip', header: 'IP' },
  {
    id: 'open',
    cell: ({ row }) => h('div', { class: 'text-right' }, h(UButton, {
      'icon': 'i-lucide-panel-right-open',
      'color': 'neutral',
      'variant': 'ghost',
      'aria-label': 'Show details',
      'onClick': () => { selected.value = row.original }
    }))
  }
]
</script>

<template>
  <PageShell id="request-logs" title="Request logs">
    <template #actions>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        aria-label="Refresh"
        :loading="status === 'pending'"
        @click="() => { refresh(); refreshSummary() }"
      />
    </template>

    <p v-if="kept" class="text-xs text-muted">
      {{ retentionSentence(kept.days) }}
    </p>

    <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <UInput
        v-model="filters.from"
        type="datetime-local"
        aria-label="From"
      />
      <UInput
        v-model="filters.to"
        type="datetime-local"
        aria-label="To"
      />
      <USelect
        v-model="filters.method"
        :items="[{ label: 'Any method', value: 'all' }, ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(m => ({ label: m, value: m }))]"
      />
      <USelect
        v-model="filters.statusClass"
        :items="[{ label: 'Any status', value: 'all' }, ...['2xx', '3xx', '4xx', '5xx'].map(m => ({ label: m, value: m }))]"
      />
      <UInput v-model="filters.path" icon="i-lucide-search" placeholder="Path starts with" />
      <UInput v-model="filters.ip" placeholder="IP" />
      <UInput v-model="filters.requestId" placeholder="Request id" />
      <div class="flex gap-2">
        <UInput
          v-model="filters.userId"
          class="flex-1"
          placeholder="User id (UUID)"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="outline"
          aria-label="Clear filters"
          @click="reset"
        />
      </div>
    </div>

    <DataRegion
      label="request summary"
      :loading="summaryLoading"
      :refreshing="summaryRefreshing"
      :error="summaryError"
      :announce="false"
      class="flex-none"
      @retry="refreshSummary()"
    >
      <template #skeleton>
        <div class="grid gap-4 lg:grid-cols-4">
          <SkeletonStats kind="summary" />
          <SkeletonStats kind="chart" chart-class="h-42.5" />
          <SkeletonStats kind="chart" chart-class="h-42.5" />
          <SkeletonStats kind="chart" chart-class="h-42.5" />
        </div>
      </template>

      <div v-if="summary" class="grid gap-4 lg:grid-cols-4">
        <UCard class="lg:col-span-1" :ui="{ body: 'flex flex-col gap-3' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              Summary
            </p>
          </template>
          <dl class="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt class="text-muted">
                Requests
              </dt>
              <dd class="text-lg font-semibold text-highlighted">
                {{ formatNumber(summary.total) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                5xx rate
              </dt>
              <dd class="text-lg font-semibold text-highlighted">
                {{ formatPercent(summary.errorRate) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Average
              </dt>
              <dd class="text-lg font-semibold text-highlighted">
                {{ summary.averageDurationMs }} ms
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Slowest
              </dt>
              <dd class="text-lg font-semibold text-highlighted">
                {{ summary.maxDurationMs }} ms
              </dd>
            </div>
          </dl>
          <p class="text-xs text-muted">
            {{ formatDateTime(summary.from) }} to {{ formatDateTime(summary.to) }}
          </p>
        </UCard>

        <UCard :ui="{ body: 'p-2 sm:p-2' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              By status class
            </p>
          </template>
          <UChart
            v-if="statusClassData.length"
            type="donut"
            :data="statusClassData"
            index="label"
            :categories="[{ key: 'count', label: 'Requests' }]"
            :height="170"
            aria-label="Requests by status class"
          />
          <p v-else class="p-3 text-sm text-muted">
            No data
          </p>
        </UCard>

        <UCard :ui="{ body: 'p-2 sm:p-2' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              By status code
            </p>
          </template>
          <UChart
            v-if="statusCodeData.length"
            type="bar"
            :data="statusCodeData"
            index="label"
            :categories="[{ key: 'count', label: 'Requests' }]"
            :height="170"
            aria-label="Requests by status code"
          />
          <p v-else class="p-3 text-sm text-muted">
            No data
          </p>
        </UCard>

        <UCard :ui="{ body: 'p-2 sm:p-2' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              By method
            </p>
          </template>
          <UChart
            v-if="methodData.length"
            type="bar"
            :data="methodData"
            index="label"
            :categories="[{ key: 'count', label: 'Requests' }]"
            :height="170"
            aria-label="Requests by method"
          />
          <p v-else class="p-3 text-sm text-muted">
            No data
          </p>
        </UCard>

        <UCard v-if="summary.topRoutes.length" class="lg:col-span-4" :ui="{ body: 'p-0 sm:p-0' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              Busiest routes
            </p>
          </template>
          <ul class="divide-y divide-default text-sm">
            <li
              v-for="route in summary.topRoutes"
              :key="`${route.method} ${route.route}`"
              class="flex items-center justify-between gap-3 px-4 py-2"
            >
              <code class="font-mono text-xs truncate">{{ route.method }} {{ route.route }}</code>
              <span class="text-muted whitespace-nowrap">{{ formatNumber(route.count) }} requests, {{ route.averageDurationMs }} ms avg</span>
            </li>
          </ul>
        </UCard>
      </div>
    </DataRegion>

    <DataRegion
      label="request logs"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-scroll-text"
      empty-title="No requests match these filters"
      empty-text="Try widening the dates or clearing a filter."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" pager />
      </template>

      <template #empty-actions>
        <UButton
          label="Clear filters"
          size="sm"
          color="neutral"
          variant="outline"
          @click="reset"
        />
      </template>

      <UTable
        class="shrink-0"
        :data="data?.items ?? []"
        :columns="columns"
        :ui="{
          base: 'table-fixed border-separate border-spacing-0',
          thead: '[&>tr]:bg-elevated/50 [&>tr]:after:content-none',
          tbody: '[&>tr]:last:[&>td]:border-b-0',
          th: 'py-2 first:rounded-l-lg last:rounded-r-lg border-y border-default first:border-l last:border-r',
          td: 'border-b border-default',
          separator: 'h-0'
        }"
      />

      <PaginationBar
        :page="page"
        :limit="limit"
        :total="data?.total ?? 0"
        @update:page="page = $event"
      />
    </DataRegion>

    <USlideover
      v-model:open="drawerOpen"
      :title="selected ? `${selected.method} ${selected.path}` : 'Request'"
      :description="selected ? formatDateTime(selected.createdAt) : ''"
      :ui="{ content: 'max-w-xl' }"
    >
      <template #body>
        <div v-if="selected" class="flex flex-col gap-5">
          <dl class="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt class="text-muted">
                Status
              </dt>
              <dd><StatusBadge :value="selected.statusCode" kind="http" /></dd>
            </div>
            <div>
              <dt class="text-muted">
                Duration
              </dt>
              <dd class="text-highlighted">
                {{ selected.durationMs }} ms
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                IP
              </dt>
              <dd class="text-highlighted">
                {{ selected.ip }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                User
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.userId ?? '-' }}
              </dd>
            </div>
            <div class="col-span-2">
              <dt class="text-muted">
                Route
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.route ?? '-' }}
              </dd>
            </div>
            <div class="col-span-2">
              <dt class="text-muted">
                Request id
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.requestId }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Request size
              </dt>
              <dd class="text-highlighted">
                {{ selected.requestBytes ?? '-' }} B
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Response size
              </dt>
              <dd class="text-highlighted">
                {{ selected.responseBytes ?? '-' }} B
              </dd>
            </div>
            <div class="col-span-2">
              <dt class="text-muted">
                User agent
              </dt>
              <dd class="text-highlighted text-xs break-all">
                {{ selected.userAgent ?? '-' }}
              </dd>
            </div>
          </dl>

          <div v-if="selected.query">
            <p class="text-sm font-medium text-highlighted mb-2">
              Query (sensitive keys redacted)
            </p>
            <JsonView :value="selected.query" />
          </div>
          <div v-if="selected.headers">
            <p class="text-sm font-medium text-highlighted mb-2">
              Headers (credentials and cookies redacted)
            </p>
            <JsonView :value="selected.headers" />
          </div>
        </div>
      </template>
    </USlideover>
  </PageShell>
</template>
