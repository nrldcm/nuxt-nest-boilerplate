<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { User } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'users:read' })
useSeoMeta({ title: 'Users' })

const UButton = resolveComponent('UButton')
const UAvatar = resolveComponent('UAvatar')
const UBadge = resolveComponent('UBadge')
const UserActions = resolveComponent('UserActions')
const StatusBadge = resolveComponent('StatusBadge')

const { can } = usePermissions()
const router = useRouter()

const search = ref('')
const debounced = refDebounced(search, 300)
const status = ref<'all' | 'active' | 'suspended' | 'pending'>('all')
const department = ref('')
const debouncedDepartment = refDebounced(department, 300)
const page = ref(1)
const limit = 20
const sort = ref<'createdAt' | 'email' | 'lastName'>('createdAt')
const order = ref<'asc' | 'desc'>('desc')

const input = computed(() => ({
  page: page.value,
  limit,
  sort: sort.value,
  order: order.value,
  ...(debounced.value.trim() ? { search: debounced.value.trim() } : {}),
  ...(status.value !== 'all' ? { status: status.value } : {}),
  ...(debouncedDepartment.value.trim() ? { department: debouncedDepartment.value.trim().toLowerCase() } : {})
}))

const { data, status: loadStatus, error, refresh, loading, refreshing } = await useRpcData('users.list', input, { key: 'users' })

watch([debounced, debouncedDepartment, status, sort, order], () => {
  page.value = 1
})

function sortHeader(label: string, key: 'createdAt' | 'email' | 'lastName') {
  const active = sort.value === key
  return h(UButton, {
    color: 'neutral',
    variant: 'ghost',
    label,
    icon: active
      ? order.value === 'asc' ? 'i-lucide-arrow-up-narrow-wide' : 'i-lucide-arrow-down-wide-narrow'
      : 'i-lucide-arrow-up-down',
    class: '-mx-2.5',
    onClick: () => {
      if (active) order.value = order.value === 'asc' ? 'desc' : 'asc'
      else {
        sort.value = key
        order.value = key === 'createdAt' ? 'desc' : 'asc'
      }
    }
  })
}

const columns: TableColumn<User>[] = [
  {
    id: 'name',
    header: () => sortHeader('Name', 'lastName'),
    cell: ({ row }) => h('div', { class: 'flex items-center gap-3' }, [
      h(UAvatar, { text: initials(row.original), size: 'md' }),
      h('div', { class: 'min-w-0' }, [
        h('p', { class: 'font-medium text-highlighted truncate' }, fullName(row.original)),
        h('p', { class: 'text-xs text-muted truncate' }, row.original.email)
      ])
    ])
  },
  {
    accessorKey: 'email',
    header: () => sortHeader('Email', 'email')
  },
  {
    accessorKey: 'department',
    header: 'Department',
    cell: ({ row }) => row.original.department ?? '-'
  },
  {
    id: 'roles',
    header: 'Roles',
    cell: ({ row }) => h('div', { class: 'flex flex-wrap gap-1' }, row.original.roles.map(role =>
      h(UBadge, { color: 'neutral', variant: 'outline' }, () => role.name)))
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => h('div', { class: 'flex items-center gap-1' }, [
      h(StatusBadge, { value: row.original.status, kind: 'user' }),
      row.original.locked ? h(UBadge, { color: 'warning', variant: 'subtle' }, () => 'locked') : null
    ])
  },
  {
    accessorKey: 'lastLoginAt',
    header: 'Last sign-in',
    cell: ({ row }) => formatDateTime(row.original.lastLoginAt)
  },
  {
    accessorKey: 'createdAt',
    header: () => sortHeader('Created', 'createdAt'),
    cell: ({ row }) => formatDate(row.original.createdAt)
  },
  {
    id: 'actions',
    cell: ({ row }) => h('div', { class: 'text-right' }, h(UserActions, { user: row.original, onChanged: () => refresh(), onDeleted: () => refresh() }))
  }
]

const skeletonColumns: SkeletonColumn[] = [
  { label: 'Name', kind: 'person' },
  { label: 'Email' },
  { label: 'Department', kind: 'short' },
  { label: 'Roles', kind: 'badge' },
  { label: 'Status', kind: 'badge' },
  { label: 'Last sign-in' },
  { label: 'Created', kind: 'short' },
  { kind: 'actions' }
]

const hasFilters = computed(() => !!search.value.trim() || status.value !== 'all' || !!department.value.trim())

function clearFilters() {
  search.value = ''
  department.value = ''
  status.value = 'all'
}

const createOpen = ref(false)

async function created(id: string) {
  await router.push(`/users/${id}`)
}
</script>

<template>
  <PageShell id="users" title="Users">
    <template #actions>
      <UButton
        v-if="can('users:create')"
        label="New user"
        icon="i-lucide-user-plus"
        @click="createOpen = true"
      />
    </template>

    <div class="flex flex-wrap items-center justify-between gap-1.5">
      <UInput
        v-model="search"
        class="max-w-sm"
        icon="i-lucide-search"
        placeholder="Search name or email"
      />

      <div class="flex flex-wrap items-center gap-1.5">
        <UInput
          v-model="department"
          class="w-40"
          icon="i-lucide-building-2"
          placeholder="Department"
        />
        <USelect
          v-model="status"
          :items="[
            { label: 'All statuses', value: 'all' },
            { label: 'Active', value: 'active' },
            { label: 'Suspended', value: 'suspended' },
            { label: 'Pending', value: 'pending' }
          ]"
          class="min-w-36"
        />
        <UButton
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="outline"
          aria-label="Refresh"
          :loading="loadStatus === 'pending'"
          @click="refresh()"
        />
      </div>
    </div>

    <DataRegion
      label="users"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-users"
      empty-title="No users match these filters"
      empty-text="Try a different search or clear a filter."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" pager />
      </template>

      <template #empty-actions>
        <UButton
          v-if="hasFilters"
          label="Clear filters"
          size="sm"
          color="neutral"
          variant="outline"
          @click="clearFilters"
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

    <UserCreateModal v-model:open="createOpen" @created="created" />
  </PageShell>
</template>
