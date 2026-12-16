<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { Permission } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'permissions:read' })
useSeoMeta({ title: 'Permissions' })

const UBadge = resolveComponent('UBadge')
const { can } = usePermissions()

const { data, error, refresh, loading, refreshing } = await useRpcData('permissions.list')
const search = ref('')

const rows = computed(() => {
  const term = search.value.trim().toLowerCase()
  return (data.value ?? []).filter(p => !term || p.code.includes(term) || p.description.toLowerCase().includes(term))
})

const skeletonColumns: SkeletonColumn[] = [
  { label: 'Permission' },
  { label: 'Resource', kind: 'badge' },
  { label: 'Description' },
  { label: 'You', kind: 'badge' }
]

const columns: TableColumn<Permission>[] = [
  {
    accessorKey: 'code',
    header: 'Permission',
    cell: ({ row }) => h('code', { class: 'text-xs font-mono text-highlighted' }, row.original.code)
  },
  {
    id: 'resource',
    header: 'Resource',
    cell: ({ row }) => h(UBadge, { color: 'neutral', variant: 'outline' }, () => row.original.code.split(':')[0])
  },
  { accessorKey: 'description', header: 'Description' },
  {
    id: 'mine',
    header: 'You',
    cell: ({ row }) => can(row.original.code)
      ? h(UBadge, { color: 'success', variant: 'subtle' }, () => 'granted')
      : h('span', { class: 'text-dimmed' }, '-')
  }
]
</script>

<template>
  <PageShell id="permissions" title="Permissions">
    <UInput
      v-model="search"
      class="max-w-sm"
      icon="i-lucide-search"
      placeholder="Filter permissions"
    />

    <p class="text-sm text-muted">
      The permission catalog is defined by the API. Grant these to roles from the role editor; use <code class="font-mono">*</code> or <code class="font-mono">resource:*</code> for wildcards.
    </p>

    <DataRegion
      label="permissions"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="rows.length === 0"
      empty-icon="i-lucide-key-round"
      empty-title="No permissions match"
      empty-text="Try a different search."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" :rows="10" />
      </template>

      <UTable
        class="shrink-0"
        :data="rows"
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
    </DataRegion>
  </PageShell>
</template>
