<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { Policy } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'policies:read' })
useSeoMeta({ title: 'Access policies' })

const UBadge = resolveComponent('UBadge')
const UButton = resolveComponent('UButton')
const StatusBadge = resolveComponent('StatusBadge')
const NuxtLink = resolveComponent('NuxtLink')

const { can } = usePermissions()
const rpc = useRpc()
const notify = useNotify()

const effect = ref<'all' | 'allow' | 'deny'>('all')
const enabled = ref<'all' | 'yes' | 'no'>('all')
const page = ref(1)
const limit = 20

const input = computed(() => ({
  page: page.value,
  limit,
  ...(effect.value !== 'all' ? { effect: effect.value } : {}),
  ...(enabled.value !== 'all' ? { enabled: enabled.value === 'yes' } : {})
}))

const { catalog } = useRuleCatalog()
const { data: permissions } = useRpcData('permissions.list', {}, { enabled: () => can('permissions:read') })

const { data, error, refresh, loading, refreshing } = await useRpcData('policies.list', input, { key: 'policies' })

watch([effect, enabled], () => {
  page.value = 1
})

const toDelete = ref<Policy | null>(null)
const deleteOpen = computed({
  get: () => !!toDelete.value,
  set: (value) => {
    if (!value) toDelete.value = null
  }
})
const deleting = ref(false)

async function remove() {
  if (deleting.value) return
  if (!toDelete.value) return
  deleting.value = true
  try {
    await rpc.call('policies.delete', { id: toDelete.value.id })
    notify.success('Policy deleted', toDelete.value.name)
    toDelete.value = null
    await refresh()
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}

const skeletonColumns: SkeletonColumn[] = [
  { label: 'Policy', kind: 'person' },
  { label: 'Effect', kind: 'badge' },
  { label: 'Actions', kind: 'badge' },
  { label: 'Status', kind: 'badge' },
  { label: 'Type', kind: 'badge' },
  { kind: 'actions' }
]

const columns: TableColumn<Policy>[] = [
  {
    accessorKey: 'name',
    header: 'Policy',
    cell: ({ row }) => h('div', { class: 'min-w-0 max-w-sm' }, [
      h(NuxtLink, { to: `/policies/${row.original.id}`, class: 'font-medium text-highlighted hover:underline' }, () => row.original.name),
      h('p', { class: 'text-xs text-muted whitespace-normal' }, row.original.description ?? '')
    ])
  },
  {
    accessorKey: 'effect',
    header: 'Effect',
    cell: ({ row }) => h(StatusBadge, { value: row.original.effect, kind: 'effect' })
  },
  {
    id: 'actions-list',
    header: 'Actions',
    cell: ({ row }) => h('div', { class: 'flex flex-wrap gap-1' }, row.original.actions.slice(0, 3).map(a =>
      h(UBadge, { color: 'neutral', variant: 'outline', class: 'max-w-full truncate', title: a }, () => actionLabel(a, permissions.value ?? [], catalog.value))).concat(
      row.original.actions.length > 3 ? [h(UBadge, { color: 'neutral', variant: 'subtle' }, () => `+${row.original.actions.length - 3}`)] : []))
  },
  {
    accessorKey: 'enabled',
    header: 'Status',
    cell: ({ row }) => h(UBadge, { color: row.original.enabled ? 'success' : 'neutral', variant: 'subtle' }, () => row.original.enabled ? 'enabled' : 'disabled')
  },
  {
    id: 'type',
    header: 'Type',
    cell: ({ row }) => h(UBadge, { color: row.original.isSystem ? 'info' : 'neutral', variant: 'subtle' }, () => row.original.isSystem ? 'built-in' : 'custom')
  },
  {
    id: 'row-actions',
    cell: ({ row }) => h('div', { class: 'flex justify-end gap-1' }, [
      h(UButton, { 'icon': 'i-lucide-pencil', 'color': 'neutral', 'variant': 'ghost', 'to': `/policies/${row.original.id}`, 'aria-label': 'Open policy' }),
      !row.original.isSystem && can('policies:delete')
        ? h(UButton, { 'icon': 'i-lucide-trash', 'color': 'error', 'variant': 'ghost', 'aria-label': 'Delete policy', 'onClick': () => { toDelete.value = row.original } })
        : null
    ])
  }
]
</script>

<template>
  <PageShell id="policies" title="Access policies">
    <template #actions>
      <UButton
        v-if="can('policies:simulate')"
        label="Simulate"
        to="/policies/simulate"
        icon="i-lucide-flask-conical"
        color="neutral"
        variant="outline"
      />
      <UButton
        v-if="can('policies:create')"
        label="New policy"
        to="/policies/new"
        icon="i-lucide-plus"
      />
    </template>

    <div class="flex flex-wrap items-center gap-1.5">
      <USelect
        v-model="effect"
        :items="[{ label: 'Block or allow', value: 'all' }, { label: 'Allow', value: 'allow' }, { label: 'Block', value: 'deny' }]"
        class="min-w-32"
      />
      <USelect
        v-model="enabled"
        :items="[{ label: 'Enabled or not', value: 'all' }, { label: 'Enabled', value: 'yes' }, { label: 'Disabled', value: 'no' }]"
        class="min-w-40"
      />
    </div>

    <DataRegion
      label="policies"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-scale"
      empty-title="No policies found"
      empty-text="Change the filters, or create a new policy."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" :rows="6" pager />
      </template>

      <template #empty-actions>
        <UButton
          v-if="effect !== 'all' || enabled !== 'all'"
          label="Clear filters"
          size="sm"
          color="neutral"
          variant="outline"
          @click="effect = 'all'; enabled = 'all'"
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

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Delete policy"
      :description="toDelete?.name"
      confirm-label="Delete"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        The policy stops applying immediately. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
