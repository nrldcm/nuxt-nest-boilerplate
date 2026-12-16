<script setup lang="ts">
import type { NotificationSummary } from '#shared/types/api'

const store = useNotifications()
const rpc = useRpc()
const route = useRoute()

const open = ref(false)
const latest = ref<NotificationSummary[]>([])
const loading = ref(false)
const failed = ref(false)

const showSkeleton = useSkeletonGate(() => loading.value && latest.value.length === 0)

const unread = computed(() => store.counts.value.inbox.unread)
const critical = computed(() => store.counts.value.inbox.bySeverity.critical > 0)
const label = computed(() => unread.value === 0 ? 'Notifications' : `Notifications, ${unread.value} unread${critical.value ? ', including critical' : ''}`)
const announce = computed(() => store.countsReady.value ? `${unread.value} unread ${unread.value === 1 ? 'notification' : 'notifications'}` : '')

async function loadLatest() {
  loading.value = true
  failed.value = false
  try {
    latest.value = (await rpc.call('notifications.list', { box: 'inbox', limit: 5 })).items
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

watch(open, (value) => {
  if (value) void loadLatest()
})

watch(() => route.fullPath, () => {
  open.value = false
})

watch(unread, () => {
  if (open.value) void loadLatest()
})
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'end', sideOffset: 8 }" :ui="{ content: 'w-[22rem] max-w-[calc(100vw-1rem)]' }">
    <UChip
      :show="unread > 0"
      :text="badgeLabel(unread)"
      :color="critical ? 'error' : 'primary'"
      size="3xl"
      inset
      :ui="{ base: 'h-4 min-w-4 px-1 text-[10px] leading-none tabular-nums' }"
    >
      <UButton
        icon="i-lucide-bell"
        color="neutral"
        variant="ghost"
        square
        :aria-label="label"
        :aria-expanded="open"
        aria-haspopup="dialog"
      />
    </UChip>
    <span class="sr-only" role="status" aria-live="polite">{{ announce }}</span>

    <template #content>
      <div class="flex flex-col">
        <div class="flex items-center justify-between border-b border-default px-3 py-2">
          <p class="text-sm font-medium text-highlighted">
            Notifications
          </p>
          <ULink to="/notifications" class="text-xs" @click="open = false">
            View all
          </ULink>
        </div>
        <SkeletonList
          v-if="showSkeleton"
          :rows="3"
          :lines="2"
          :framed="false"
          compact
        />
        <div v-else-if="loading && latest.length === 0" class="h-24" />
        <p v-else-if="failed" class="p-4 text-center text-sm text-muted">
          Could not load your notifications.
          <UButton
            label="Retry"
            variant="link"
            size="xs"
            color="neutral"
            @click="loadLatest"
          />
        </p>
        <p v-else-if="latest.length === 0" class="p-6 text-center text-sm text-muted">
          You are all caught up.
        </p>
        <ul v-else class="max-h-96 divide-y divide-default overflow-y-auto">
          <li v-for="item in latest" :key="item.id">
            <NuxtLink
              :to="{ path: '/notifications', query: { id: item.id } }"
              class="flex gap-3 border-l-2 px-3 py-2.5 hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none"
              :class="SEVERITY_META[item.severity].edge"
              @click="open = false"
            >
              <UIcon :name="SEVERITY_META[item.severity].icon" class="mt-0.5 size-4 shrink-0" :class="SEVERITY_META[item.severity].text" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm" :class="item.read ? 'text-default' : 'font-semibold text-highlighted'">
                  <span class="sr-only">{{ SEVERITY_META[item.severity].label }}, {{ item.read ? 'read' : 'unread' }}. </span>{{ item.title }}
                </span>
                <span class="block truncate text-xs text-muted">{{ relativeTime(item.createdAt) }}</span>
              </span>
              <span v-if="!item.read" class="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
            </NuxtLink>
          </li>
        </ul>
      </div>
    </template>
  </UPopover>
</template>
