<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { SsoClient, SsoClientWithSecret } from '#shared/types/api'
import type { SkeletonColumn } from '~/components/SkeletonTable.vue'

definePageMeta({ permission: 'sso-clients:read' })
useSeoMeta({ title: 'Single sign-on' })

const UBadge = resolveComponent('UBadge')
const UButton = resolveComponent('UButton')

const { can } = usePermissions()
const rpc = useRpc()
const notify = useNotify()
const origin = useRequestURL().origin

const { data, error, refresh, loading, refreshing } = await useRpcData('ssoClients.list')

const createOpen = ref(false)
const created = ref<SsoClientWithSecret | null>(null)
const secretOpen = computed({
  get: () => !!created.value,
  set: (value) => {
    if (!value) created.value = null
  }
})
const toDelete = ref<SsoClient | null>(null)
const deleteOpen = computed({
  get: () => !!toDelete.value,
  set: (value) => {
    if (!value) toDelete.value = null
  }
})
const deleting = ref(false)

async function onCreated(result: SsoClientWithSecret) {
  created.value = result
  await refresh()
}

async function remove() {
  if (!toDelete.value) return
  deleting.value = true
  try {
    await rpc.call('ssoClients.delete', { id: toDelete.value.id })
    notify.success('App removed', toDelete.value.name)
    toDelete.value = null
    await refresh()
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}

const skeletonColumns: SkeletonColumn[] = [
  { label: 'App', kind: 'person' },
  { label: 'Type', kind: 'badge' },
  { label: 'Status', kind: 'badge' },
  { label: 'Updated', kind: 'short' },
  { kind: 'actions' }
]

const columns: TableColumn<SsoClient>[] = [
  {
    accessorKey: 'name',
    header: 'App',
    cell: ({ row }) => h('div', { class: 'min-w-0' }, [
      h(resolveComponent('NuxtLink'), { to: `/sso-clients/${row.original.id}`, class: 'font-medium text-highlighted hover:underline' }, () => row.original.name),
      h('p', { class: 'text-xs text-muted truncate font-mono' }, row.original.clientId)
    ])
  },
  {
    id: 'type',
    header: 'Type',
    cell: ({ row }) => h(UBadge, { color: 'neutral', variant: 'subtle' }, () => row.original.type === 'public' ? 'public' : 'server-side')
  },
  {
    id: 'status',
    header: 'Status',
    cell: ({ row }) => h(UBadge, { color: row.original.enabled ? 'success' : 'neutral', variant: 'subtle' }, () => row.original.enabled ? 'enabled' : 'disabled')
  },
  {
    accessorKey: 'updatedAt',
    header: 'Updated',
    cell: ({ row }) => formatDate(row.original.updatedAt)
  },
  {
    id: 'actions',
    cell: ({ row }) => h('div', { class: 'flex justify-end gap-1' }, [
      h(UButton, { 'icon': 'i-lucide-pencil', 'color': 'neutral', 'variant': 'ghost', 'to': `/sso-clients/${row.original.id}`, 'aria-label': 'Open app' }),
      can('sso-clients:manage')
        ? h(UButton, { 'icon': 'i-lucide-trash', 'color': 'error', 'variant': 'ghost', 'aria-label': 'Remove app', 'onClick': () => { toDelete.value = row.original } })
        : null
    ])
  }
]
</script>

<template>
  <PageShell id="sso-clients" title="Single sign-on">
    <template #actions>
      <UButton
        v-if="can('sso-clients:manage')"
        label="Register app"
        icon="i-lucide-plus"
        @click="createOpen = true"
      />
    </template>

    <p class="text-sm text-muted">
      Apps on other domains can send users here to sign in. Discovery document:
      <code class="font-mono text-xs break-all">{{ origin }}/.well-known/openid-configuration</code>
    </p>

    <DataRegion
      label="apps"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.length"
      empty-icon="i-lucide-app-window"
      empty-title="No apps yet"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonTable :columns="skeletonColumns" :rows="4" />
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

    <SsoClientCreateModal v-model:open="createOpen" @created="onCreated" />

    <SsoSecretModal
      v-model:open="secretOpen"
      :client-id="created?.client.clientId ?? ''"
      :secret="created?.clientSecret ?? null"
    />

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Remove app"
      :description="toDelete?.name"
      confirm-label="Remove"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        The app can no longer sign anyone in or renew its tokens. Access tokens it already holds keep working until they expire. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
