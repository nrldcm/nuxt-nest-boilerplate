<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { AuditTrailEntry } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'audit-trail:read' })
useSeoMeta({ title: 'Audit logs' })

const linked = useRoute().query
// A saved link from before the pages moved can carry its filters.
const fromLink = (name: string) => {
  const value = linked[name]
  return typeof value === 'string' ? value : ''
}

const UButton = resolveComponent('UButton')
const StatusBadge = resolveComponent('StatusBadge')

const filters = reactive({
  action: fromLink('action'),
  resourceType: fromLink('resourceType'),
  resourceId: fromLink('resourceId'),
  actorId: fromLink('actorId'),
  requestId: fromLink('requestId'),
  outcome: 'all' as 'all' | 'success' | 'denied' | 'failure',
  from: '',
  to: ''
})
const debounced = refDebounced(computed(() => JSON.stringify(filters)), 400)
const page = ref(1)
const limit = 25

const input = computed(() => {
  const f = JSON.parse(debounced.value) as typeof filters
  return {
    page: page.value,
    limit,
    ...(f.action.trim() ? { action: f.action.trim() } : {}),
    ...(f.resourceType.trim() ? { resourceType: f.resourceType.trim() } : {}),
    ...(f.resourceId.trim() ? { resourceId: f.resourceId.trim() } : {}),
    ...(/^[0-9a-f-]{36}$/i.test(f.actorId.trim()) ? { actorId: f.actorId.trim() } : {}),
    ...(f.requestId.trim() ? { requestId: f.requestId.trim() } : {}),
    ...(f.outcome !== 'all' ? { outcome: f.outcome } : {}),
    ...(toIso(f.from) ? { from: toIso(f.from) } : {}),
    ...(toIso(f.to) ? { to: toIso(f.to) } : {})
  }
})

const { data, status, error, refresh, loading, refreshing } = await useRpcData('auditTrail.list', input, { key: 'audit-events' })
const { data: kept } = await useRpcData('auditTrail.filters', {}, { key: 'audit-events-retention' })

watch(debounced, () => {
  page.value = 1
})

function reset() {
  Object.assign(filters, { action: '', resourceType: '', resourceId: '', actorId: '', requestId: '', outcome: 'all', from: '', to: '' })
}

const selected = ref<AuditTrailEntry | null>(null)
const drawerOpen = computed({
  get: () => !!selected.value,
  set: (value) => {
    if (!value) selected.value = null
  }
})

const skeletonColumns: SkeletonColumn[] = [
  { label: 'When' },
  { label: 'Action' },
  { label: 'Resource', kind: 'person' },
  { label: 'Outcome', kind: 'badge' },
  { label: 'IP', kind: 'short' },
  { kind: 'actions' }
]

const columns: TableColumn<AuditTrailEntry>[] = [
  {
    accessorKey: 'createdAt',
    header: 'When',
    cell: ({ row }) => formatDateTime(row.original.createdAt)
  },
  {
    accessorKey: 'action',
    header: 'Action',
    cell: ({ row }) => h('code', { class: 'text-xs font-mono text-highlighted' }, row.original.action)
  },
  {
    id: 'resource',
    header: 'Resource',
    cell: ({ row }) => row.original.resourceType
      ? h('div', { class: 'min-w-0' }, [
          h('p', { class: 'text-sm' }, row.original.resourceType),
          h('p', { class: 'text-xs text-muted truncate font-mono' }, row.original.resourceId ?? '')
        ])
      : '-'
  },
  {
    accessorKey: 'outcome',
    header: 'Outcome',
    cell: ({ row }) => h(StatusBadge, { value: row.original.outcome, kind: 'outcome' })
  },
  {
    accessorKey: 'ip',
    header: 'IP',
    cell: ({ row }) => row.original.ip ?? '-'
  },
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
  <PageShell id="audit-logs" title="Audit logs">
    <template #actions>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        aria-label="Refresh"
        :loading="status === 'pending'"
        @click="refresh()"
      />
    </template>

    <div v-if="kept" class="flex flex-col gap-1">
      <p class="text-sm text-muted">
        The technical record of every event: sign-ins, verification steps and changes, with the raw details. For a plain-words list of changes, see the audit trail.
      </p>
      <p class="text-xs text-muted">
        {{ retentionSentence(kept.retention.auditLogsDays, 'Security events') }}
        {{ retentionSentence(kept.retention.auditTrailDays, 'Changes') }}
      </p>
    </div>

    <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <UInput v-model="filters.action" icon="i-lucide-search" placeholder="Action, e.g. users:update" />
      <UInput v-model="filters.resourceType" placeholder="Resource type" />
      <UInput v-model="filters.resourceId" placeholder="Resource id" />
      <UInput v-model="filters.actorId" placeholder="Actor id (UUID)" />
      <UInput v-model="filters.requestId" placeholder="Request id" />
      <USelect
        v-model="filters.outcome"
        :items="[{ label: 'Any outcome', value: 'all' }, { label: 'Success', value: 'success' }, { label: 'Denied', value: 'denied' }, { label: 'Failure', value: 'failure' }]"
      />
      <UInput
        v-model="filters.from"
        type="datetime-local"
        aria-label="From"
      />
      <div class="flex gap-2">
        <UInput
          v-model="filters.to"
          type="datetime-local"
          class="flex-1"
          aria-label="To"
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
      label="audit entries"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-scroll-text"
      empty-title="No entries match these filters"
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
      :title="selected?.action ?? 'Entry'"
      :description="selected ? formatDateTime(selected.createdAt) : ''"
      :ui="{ content: 'max-w-xl' }"
    >
      <template #body>
        <div v-if="selected" class="flex flex-col gap-5">
          <dl class="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt class="text-muted">
                Outcome
              </dt>
              <dd><StatusBadge :value="selected.outcome" kind="outcome" /></dd>
            </div>
            <div>
              <dt class="text-muted">
                IP
              </dt>
              <dd class="text-highlighted">
                {{ selected.ip ?? '-' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Actor
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.actorId ?? '-' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Resource
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.resourceType ?? '-' }} {{ selected.resourceId }}
              </dd>
            </div>
            <div class="col-span-2">
              <dt class="text-muted">
                Request id
              </dt>
              <dd class="text-highlighted font-mono text-xs break-all">
                {{ selected.requestId ?? '-' }}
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

          <div>
            <p class="text-sm font-medium text-highlighted mb-2">
              Changes
            </p>
            <DiffView :details="selected.details" />
          </div>
        </div>
      </template>
    </USlideover>
  </PageShell>
</template>
