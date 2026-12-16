<script setup lang="ts">
import { useIntersectionObserver } from '@vueuse/core'
import type { NotificationCategory, NotificationDetail, NotificationSeverity } from '#shared/types/api'

useSeoMeta({ title: 'Notifications' })

type Tab = 'unread' | 'all' | 'archived'
const TAB_FILTERS: Record<Tab, { box: Box, unread: boolean }> = {
  unread: { box: 'inbox', unread: true },
  all: { box: 'all', unread: false },
  archived: { box: 'archived', unread: false }
}

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const toast = useToast()
const store = useNotifications()
const now = useNow({ interval: 60_000 })

function parse<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : undefined
}

const tab = computed<Tab>(() => parse(route.query.tab, ['unread', 'all', 'archived'] as const) ?? 'unread')
const category = computed(() => parse(route.query.category, ['security', 'account', 'system', 'app'] as const))
const severity = computed(() => parse(route.query.severity, ['critical', 'warning', 'info'] as const))
const openId = computed(() => typeof route.query.id === 'string' ? route.query.id : null)

function wanted() {
  return { ...TAB_FILTERS[tab.value], category: category.value, severity: severity.value }
}

Object.assign(store.filters, wanted())

const { data: first, error: firstError, status: firstStatus } = await useAsyncData(`notifications-first:${tab.value}:${category.value ?? ''}:${severity.value ?? ''}`, async () => {
  const [page, counts] = await Promise.all([
    rpc.call('notifications.list', {
      box: store.filters.box,
      ...(store.filters.unread ? { unread: true } : {}),
      ...(category.value ? { category: category.value } : {}),
      ...(severity.value ? { severity: severity.value } : {}),
      limit: 30
    }),
    rpc.call('notifications.counts')
  ])
  return { page, counts }
}, { lazy: true })

if (first.value && !store.loaded.value) store.seed(first.value.page, first.value.counts)

// After a click on a link the page shows at once; the first answer lands here (and always replaces an older, remembered list).
watch(first, (value) => {
  if (value) store.seed(value.page, value.counts)
})
watch(firstError, (value) => {
  if (value && !store.loaded.value) void store.load()
})

const firstPending = computed(() => !firstError.value && (firstStatus.value === 'idle' || firstStatus.value === 'pending'))
const initialBusy = computed(() => (!store.loaded.value && (firstPending.value || store.loading.value)) || (store.loading.value && store.items.value.length === 0))
const listRefreshing = computed(() => !initialBusy.value && (store.loading.value || (firstPending.value && store.loaded.value)))
const listError = computed(() => store.items.value.length === 0 && !initialBusy.value ? store.error.value : undefined)

watch(() => [tab.value, category.value, severity.value] as const, async () => {
  selected.value = new Set()
  anchor.value = null
  active.value = null
  await store.setFilters(wanted())
})

function setQuery(patch: Record<string, string | undefined>) {
  const merged: Record<string, unknown> = { ...route.query, ...patch }
  const query = Object.fromEntries(Object.entries(merged).filter(([key, value]) => value !== undefined && !(key === 'tab' && value === 'unread')))
  router.replace({ query: query as Record<string, string> })
}

const tabs = computed(() => [
  { label: 'Unread', value: 'unread', badge: store.counts.value.inbox.unread },
  { label: 'All', value: 'all', badge: store.counts.value.all.total },
  { label: 'Archived', value: 'archived', badge: store.counts.value.archived.total }
])

const hasFilters = computed(() => !!category.value || !!severity.value)

function toggleCategory(value: NotificationCategory) {
  setQuery({ category: category.value === value ? undefined : value, id: undefined })
}

function toggleSeverity(value: NotificationSeverity) {
  setQuery({ severity: severity.value === value ? undefined : value, id: undefined })
}

function clearFilters() {
  setQuery({ category: undefined, severity: undefined })
}

useHead({ title: computed(() => `${store.counts.value.inbox.unread > 0 ? `(${store.counts.value.inbox.unread}) ` : ''}Notifications`) })

const groups = computed(() => {
  const out: Array<{ label: DayGroup, items: typeof store.items.value }> = []
  for (const item of store.items.value) {
    const label = dayGroup(item.createdAt, now.value.getTime())
    const last = out.at(-1)
    if (last?.label === label) last.items.push(item)
    else out.push({ label, items: [item] })
  }
  return out
})

const selected = ref(new Set<string>())
const anchor = ref<string | null>(null)
const active = ref<string | null>(null)

const allSelected = computed(() => store.items.value.length > 0 && store.items.value.every(item => selected.value.has(item.id)))
const someSelected = computed(() => selected.value.size > 0 && !allSelected.value)

watch(() => store.items.value, (items) => {
  const ids = new Set(items.map(item => item.id))
  if ([...selected.value].some(id => !ids.has(id))) selected.value = new Set([...selected.value].filter(id => ids.has(id)))
  if (active.value && !ids.has(active.value)) active.value = null
})

function select(id: string, event: MouseEvent | KeyboardEvent) {
  const next = new Set(selected.value)
  if (event.shiftKey && anchor.value && store.indexById.value.has(anchor.value)) {
    const from = store.indexById.value.get(anchor.value)!
    const to = store.indexById.value.get(id)!
    const [low, high] = from < to ? [from, to] : [to, from]
    for (let i = low; i <= high; i++) next.add(store.items.value[i]!.id)
  } else if (next.has(id)) next.delete(id)
  else next.add(id)
  anchor.value = id
  selected.value = next
}

function toggleAll() {
  selected.value = allSelected.value ? new Set() : new Set(store.items.value.map(item => item.id))
}

const details = reactive(new Map<string, NotificationDetail>())
const loadingDetail = ref(new Set<string>())
const pending = new Map<string, Promise<void>>()

function fetchDetail(id: string): Promise<void> {
  if (details.has(id)) return Promise.resolve()
  const existing = pending.get(id)
  if (existing) return existing
  loadingDetail.value = new Set(loadingDetail.value).add(id)
  const request = rpc.call('notifications.get', { id })
    .then((detail) => {
      details.set(id, detail)
    })
    .catch(() => undefined)
    .finally(() => {
      pending.delete(id)
      const next = new Set(loadingDetail.value)
      next.delete(id)
      loadingDetail.value = next
    })
  pending.set(id, request)
  return request
}

async function toggle(id: string) {
  active.value = id
  if (openId.value === id) {
    setQuery({ id: undefined })
    return
  }
  setQuery({ id })
  await fetchDetail(id)
}

watch(openId, async (id) => {
  if (!id) return
  await fetchDetail(id)
  const item = store.items.value.find(entry => entry.id === id)
  if (item && !item.read && item.archivedAt === null) await store.setRead(id, true)
}, { immediate: true })

const pinned = computed(() => openId.value && !store.indexById.value.has(openId.value) ? details.get(openId.value) ?? null : null)

function targets(id?: string): string[] {
  if (selected.value.size > 0 && (!id || selected.value.has(id))) return [...selected.value]
  const single = id ?? active.value
  return single ? [single] : []
}

async function toggleRead(id?: string) {
  const ids = targets(id)
  if (ids.length === 0) return
  if (ids.length === 1) {
    const item = store.items.value.find(entry => entry.id === ids[0])
    if (item) await store.setRead(item.id, !item.read)
  } else {
    const anyUnread = ids.some(entry => store.items.value.find(item => item.id === entry)?.read === false)
    await store.bulk(ids, anyUnread ? 'read' : 'unread')
  }
  selected.value = new Set()
}

async function archive(id?: string) {
  const ids = targets(id)
  if (ids.length === 0) return
  const restoring = tab.value === 'archived'
  const result = ids.length === 1
    ? await archiveOne(ids[0]!, restoring)
    : await store.bulk(ids, restoring ? 'unarchive' : 'archive')
  selected.value = new Set()
  if (result.ok > 0 && !restoring) {
    toast.add({
      title: result.ok === 1 ? 'Archived' : `${result.ok} archived`,
      icon: 'i-lucide-archive',
      duration: 5000,
      actions: [{ label: 'Undo', color: 'neutral', variant: 'outline', onClick: () => void store.bulk(ids, 'unarchive').then(() => store.load()) }]
    })
  }
}

async function archiveOne(id: string, restoring: boolean) {
  await store.setArchived(id, !restoring)
  return { ok: 1, failed: 0 }
}

const confirmDelete = ref<string[]>([])
const deleteOpen = computed({
  get: () => confirmDelete.value.length > 0,
  set: (value: boolean) => {
    if (!value) confirmDelete.value = []
  }
})
const deleting = ref(false)

function askDelete(id?: string) {
  const ids = targets(id).filter((entry) => {
    const item = store.items.value.find(candidate => candidate.id === entry)
    return !item || canDelete(item)
  })
  if (ids.length === 0) {
    toast.add({ title: 'Read it first', description: 'Unread critical notifications cannot be deleted.', icon: 'i-lucide-info' })
    return
  }
  confirmDelete.value = ids
}

async function performDelete() {
  if (deleting.value) return
  deleting.value = true
  const ids = confirmDelete.value
  const result = ids.length === 1 ? { ok: Number(await store.remove(ids[0]!)), failed: 0 } : await store.bulk(ids, 'delete')
  deleting.value = false
  confirmDelete.value = []
  selected.value = new Set()
  if (result.ok > 0 && ids.length === 1 && openId.value === ids[0]) setQuery({ id: undefined })
  if (result.failed > 0) notify.error(new Error(`${result.failed} could not be deleted.`), 'Some were not deleted')
}

const readAllOpen = ref(false)

const bulkBusy = ref(false)

async function bulkAction(action: 'read' | 'unread' | 'archive' | 'unarchive') {
  if (bulkBusy.value) return
  bulkBusy.value = true
  try {
    await store.bulk([...selected.value], action)
    selected.value = new Set()
  } finally {
    bulkBusy.value = false
  }
}

const archivingRead = ref(false)

async function archiveRead() {
  if (archivingRead.value) return
  archivingRead.value = true
  try {
    await store.archiveAllRead()
  } finally {
    archivingRead.value = false
  }
}

const sentinel = useTemplateRef<HTMLElement>('sentinel')
useIntersectionObserver(sentinel, ([entry]) => {
  if (entry?.isIntersecting) void store.loadMore()
}, { rootMargin: '400px' })

const helpOpen = ref(false)

function focusItem(id: string | null) {
  if (!id) return
  active.value = id
  document.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus()
}

function step(delta: 1 | -1) {
  const items = store.items.value
  if (items.length === 0) return
  const current = active.value ? store.indexById.value.get(active.value) ?? -1 : -1
  const next = Math.min(items.length - 1, Math.max(0, current + delta))
  focusItem(items[next]!.id)
  if (next >= items.length - 3) void store.loadMore()
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.isContentEditable || (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && (el as HTMLInputElement).type !== 'checkbox')
}

useEventListener(document, 'keydown', (event: KeyboardEvent) => {
  if (event.ctrlKey || event.metaKey || event.altKey || typing(event.target) || document.querySelector('[role="dialog"]')) return
  const key = event.key
  if (key === 'j') step(1)
  else if (key === 'k') step(-1)
  else if (key === 'x' && active.value) select(active.value, event)
  else if (key === 'e') void archive()
  else if (key === 'r' || key === 'u') void toggleRead()
  else if (key === '#') askDelete()
  else if (key === 'A' && event.shiftKey) readAllOpen.value = true
  else if (key === '?') helpOpen.value = true
  else return
  event.preventDefault()
})

const SHORTCUTS = [
  ['j / k', 'Next / previous notification'],
  ['Enter', 'Open or close details'],
  ['x', 'Select'],
  ['r', 'Mark read or unread'],
  ['e', 'Archive or restore'],
  ['#', 'Delete permanently'],
  ['Shift + A', 'Mark all as read'],
  ['?', 'Show this list']
]

const showEmpty = computed(() => store.loaded.value && !store.loading.value && store.items.value.length === 0)
const emptyText = computed(() => {
  if (hasFilters.value) return { title: 'Nothing matches these filters', body: 'Try removing a filter to see more.' }
  if (tab.value === 'unread') return { title: 'You are all caught up', body: 'New alerts about your account will show up here.' }
  if (tab.value === 'archived') return { title: 'Nothing archived', body: 'Archived notifications are kept here.' }
  return { title: 'No notifications yet', body: 'Alerts about sign-ins, security and your account will show up here.' }
})

const markingAll = ref(false)
const readAllText = computed(() => {
  const { unread, byCategory } = store.counts.value.inbox
  const count = category.value ? byCategory[category.value] : unread
  const what = `${count} unread ${category.value ? `${CATEGORY_LABELS[category.value]} ` : ''}notification${count === 1 ? '' : 's'}`
  return `This marks ${what} as read. Nothing is deleted.`
})

async function markAllRead() {
  if (markingAll.value) return
  markingAll.value = true
  try {
    await store.markAllRead(category.value)
  } finally {
    markingAll.value = false
    readAllOpen.value = false
  }
}
</script>

<template>
  <PageShell id="notifications" title="Notifications">
    <template #actions>
      <UButton
        label="Mark all read"
        icon="i-lucide-check-check"
        color="neutral"
        variant="outline"
        size="sm"
        :disabled="store.counts.value.inbox.unread === 0"
        @click="readAllOpen = true"
      />
      <UButton
        label="Archive all read"
        icon="i-lucide-archive"
        color="neutral"
        variant="outline"
        size="sm"
        class="hidden sm:inline-flex"
        :loading="archivingRead"
        @click="archiveRead"
      />
      <UButton
        icon="i-lucide-keyboard"
        color="neutral"
        variant="ghost"
        size="sm"
        aria-label="Keyboard shortcuts"
        @click="helpOpen = true"
      />
    </template>

    <div class="mx-auto flex w-full flex-col gap-3 lg:max-w-4xl">
      <UTabs
        :model-value="tab"
        :items="tabs"
        :content="false"
        variant="link"
        :ui="{ list: 'overflow-x-auto' }"
        @update:model-value="setQuery({ tab: String($event), id: undefined })"
      />

      <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
        <UButton
          v-for="value in (['security', 'account', 'system', 'app'] as const)"
          :key="value"
          :label="CATEGORY_LABELS[value]"
          size="xs"
          :color="category === value ? 'primary' : 'neutral'"
          :variant="category === value ? 'subtle' : 'outline'"
          :aria-pressed="category === value"
          @click="toggleCategory(value)"
        >
          <template #trailing>
            <UBadge
              v-if="store.counts.value.inbox.byCategory[value] > 0"
              :label="store.counts.value.inbox.byCategory[value]"
              size="sm"
              color="neutral"
              variant="subtle"
            />
          </template>
        </UButton>
        <USeparator orientation="vertical" class="h-5" />
        <UButton
          v-for="value in (['critical', 'warning', 'info'] as const)"
          :key="value"
          :label="SEVERITY_META[value].label"
          size="xs"
          :color="severity === value ? SEVERITY_META[value].color : 'neutral'"
          :variant="severity === value ? 'subtle' : 'outline'"
          :aria-pressed="severity === value"
          @click="toggleSeverity(value)"
        >
          <template #trailing>
            <UBadge
              v-if="store.counts.value.inbox.bySeverity[value] > 0"
              :label="store.counts.value.inbox.bySeverity[value]"
              size="sm"
              color="neutral"
              variant="subtle"
            />
          </template>
        </UButton>
        <UButton
          v-if="hasFilters"
          label="Clear filters"
          size="xs"
          color="neutral"
          variant="link"
          @click="clearFilters"
        />
      </div>

      <div v-if="store.items.value.length > 0 || selected.size > 0" class="sticky top-0 z-10 flex items-center gap-3 rounded-md bg-elevated/80 px-3 py-1.5 text-sm backdrop-blur">
        <input
          type="checkbox"
          class="size-4 cursor-pointer accent-primary"
          :checked="allSelected"
          :indeterminate="someSelected"
          aria-label="Select all loaded notifications"
          @change="toggleAll"
        >
        <template v-if="selected.size > 0">
          <span aria-live="polite">{{ selected.size }} selected</span>
          <UButton
            label="Mark read"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="bulkBusy"
            @click="bulkAction('read')"
          />
          <UButton
            label="Mark unread"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="bulkBusy"
            @click="bulkAction('unread')"
          />
          <UButton
            v-if="tab !== 'archived'"
            label="Archive"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="bulkBusy"
            @click="bulkAction('archive')"
          />
          <UButton
            v-else
            label="Restore"
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="bulkBusy"
            @click="bulkAction('unarchive')"
          />
          <UButton
            label="Delete"
            size="xs"
            color="error"
            variant="subtle"
            @click="askDelete()"
          />
          <UButton
            label="Clear"
            size="xs"
            color="neutral"
            variant="link"
            @click="selected = new Set()"
          />
        </template>
        <span v-else class="text-muted">Select all loaded</span>
      </div>

      <button
        v-if="store.pendingNew.value > 0"
        type="button"
        class="mx-auto rounded-full bg-primary px-3 py-1 text-xs font-medium text-inverted shadow focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        role="status"
        @click="store.showNew()"
      >
        {{ store.pendingNew.value }} new {{ store.pendingNew.value === 1 ? 'notification' : 'notifications' }}
      </button>

      <DataRegion
        label="notifications"
        :loading="initialBusy"
        :refreshing="listRefreshing"
        :error="listError"
        :empty="showEmpty && !pinned"
        @retry="store.load()"
      >
        <template #skeleton>
          <SkeletonList :rows="6" leading="select" trailing="time" />
        </template>

        <template #empty>
          <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-accented p-12 text-center">
            <UIcon :name="tab === 'unread' ? 'i-lucide-party-popper' : 'i-lucide-inbox'" class="size-7 text-muted" />
            <p class="text-sm font-medium text-highlighted">
              {{ emptyText.title }}
            </p>
            <p class="text-xs text-muted">
              {{ emptyText.body }}
            </p>
            <UButton
              v-if="hasFilters"
              label="Clear filters"
              size="sm"
              color="neutral"
              variant="outline"
              @click="clearFilters"
            />
            <UButton
              v-else-if="tab === 'unread'"
              label="See all notifications"
              size="sm"
              color="neutral"
              variant="outline"
              @click="setQuery({ tab: 'all' })"
            />
          </div>
        </template>

        <div v-if="pinned" class="overflow-hidden rounded-lg ring ring-default">
          <p class="px-4 py-2 text-sm font-medium text-highlighted">
            {{ pinned.title }}
          </p>
          <NotificationDetailPanel :detail="pinned" />
        </div>

        <div
          role="feed"
          aria-label="Notifications"
          :aria-busy="store.loading.value"
          class="flex flex-col gap-4"
        >
          <section v-for="group in groups" :key="group.label" :aria-label="group.label">
            <h2 class="px-1 pb-1 text-xs font-medium tracking-wide text-muted uppercase">
              {{ group.label }}
            </h2>
            <div class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default">
              <NotificationRow
                v-for="item in group.items"
                :key="item.id"
                :item="item"
                :selected="selected.has(item.id)"
                :active="active === item.id"
                :expanded="openId === item.id"
                :detail="details.get(item.id) ?? null"
                :detail-loading="loadingDetail.has(item.id)"
                :now="now.getTime()"
                @select="select(item.id, $event)"
                @toggle="toggle(item.id)"
                @read="toggleRead(item.id)"
                @archive="archive(item.id)"
                @remove="askDelete(item.id)"
                @prefetch="fetchDetail(item.id)"
                @focus="active = item.id"
              />
            </div>
          </section>
        </div>

        <div ref="sentinel" class="flex h-10 items-center justify-center">
          <UIcon v-if="store.loadingMore.value" name="i-lucide-loader-circle" class="size-5 animate-spin text-muted" />
          <UButton
            v-else-if="store.hasMore.value"
            label="Load more"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="store.loadMore()"
          />
          <span v-else-if="store.items.value.length > 0" class="text-xs text-dimmed">That is everything.</span>
        </div>
      </DataRegion>
    </div>

    <ConfirmModal
      v-model:open="deleteOpen"
      :title="confirmDelete.length === 1 ? 'Delete this notification?' : `Delete ${confirmDelete.length} notifications?`"
      confirm-label="Delete permanently"
      color="error"
      :loading="deleting"
      @confirm="performDelete"
    >
      <p class="text-sm text-muted">
        This cannot be undone. Your account's security history is kept, only the notification is removed.
      </p>
    </ConfirmModal>

    <ConfirmModal
      v-model:open="readAllOpen"
      title="Mark everything as read?"
      :description="readAllText"
      confirm-label="Mark all read"
      :loading="markingAll"
      @confirm="markAllRead"
    />

    <UModal v-model:open="helpOpen" title="Keyboard shortcuts" description="Available on this page when you are not typing.">
      <template #body>
        <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <template v-for="[keys, text] in SHORTCUTS" :key="keys">
            <dt><kbd class="rounded bg-elevated px-1.5 py-0.5 font-mono text-xs">{{ keys }}</kbd></dt>
            <dd>{{ text }}</dd>
          </template>
        </dl>
      </template>
    </UModal>
  </PageShell>
</template>
