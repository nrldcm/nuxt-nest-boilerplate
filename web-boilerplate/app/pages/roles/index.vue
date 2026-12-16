<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { Role } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'roles:read' })
useSeoMeta({ title: 'Roles' })

const UBadge = resolveComponent('UBadge')
const UButton = resolveComponent('UButton')

const { can } = usePermissions()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()

const { data, error, refresh, loading, refreshing } = await useRpcData('roles.list')

const createOpen = ref(false)
const toDelete = ref<Role | null>(null)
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
    await rpc.call('roles.delete', { id: toDelete.value.id })
    notify.success('Role deleted', toDelete.value.name)
    toDelete.value = null
    await refresh()
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}

const skeletonColumns: SkeletonColumn[] = [
  { label: 'Role', kind: 'person' },
  { label: 'Level', kind: 'short' },
  { label: 'Grants', kind: 'short' },
  { label: 'Type', kind: 'badge' },
  { label: 'Updated', kind: 'short' },
  { kind: 'actions' }
]

const columns: TableColumn<Role>[] = [
  {
    accessorKey: 'name',
    header: 'Role',
    cell: ({ row }) => h('div', { class: 'min-w-0' }, [
      h(resolveComponent('NuxtLink'), { to: `/roles/${row.original.id}`, class: 'font-medium text-highlighted hover:underline' }, () => row.original.name),
      h('p', { class: 'text-xs text-muted truncate' }, row.original.description ?? '')
    ])
  },
  { accessorKey: 'level', header: 'Level' },
  {
    id: 'grants',
    header: 'Grants',
    cell: ({ row }) => `${row.original.grants.length}`
  },
  {
    id: 'type',
    header: 'Type',
    cell: ({ row }) => h(UBadge, { color: row.original.isSystem ? 'info' : 'neutral', variant: 'subtle' }, () => row.original.isSystem ? 'built-in' : 'custom')
  },
  {
    accessorKey: 'updatedAt',
    header: 'Updated',
    cell: ({ row }) => formatDate(row.original.updatedAt)
  },
  {
    id: 'actions',
    cell: ({ row }) => h('div', { class: 'flex justify-end gap-1' }, [
      h(UButton, { 'icon': 'i-lucide-pencil', 'color': 'neutral', 'variant': 'ghost', 'to': `/roles/${row.original.id}`, 'aria-label': 'Open role' }),
      !row.original.isSystem && can('roles:delete')
        ? h(UButton, { 'icon': 'i-lucide-trash', 'color': 'error', 'variant': 'ghost', 'aria-label': 'Delete role', 'onClick': () => { toDelete.value = row.original } })
        : null
    ])
  }
]
</script>

<template>
  <PageShell id="roles" title="Roles">
    <template #actions>
      <UButton
        v-if="can('roles:create')"
        label="New role"
        icon="i-lucide-plus"
        @click="createOpen = true"
      />
    </template>

    <DataRegion
      label="roles"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.length"
      empty-icon="i-lucide-user-cog"
      empty-title="No roles yet"
      empty-text="Create a role to group permissions for your team."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" :rows="6" />
      </template>

      <UTable
        class="shrink-0"
        :data="data ?? []"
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

    <RoleCreateModal v-model:open="createOpen" @created="(id: string) => router.push(`/roles/${id}`)" />

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Delete role"
      :description="toDelete?.name"
      confirm-label="Delete"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        Users holding this role lose its permissions. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
