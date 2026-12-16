<script setup lang="ts">
import type { NotificationDetail, NotificationSummary } from '#shared/types/api'

const props = defineProps<{
  item: NotificationSummary
  selected: boolean
  active: boolean
  expanded: boolean
  detail: NotificationDetail | null
  detailLoading: boolean
  now: number
}>()

const emit = defineEmits<{
  select: [event: MouseEvent | KeyboardEvent]
  toggle: []
  read: []
  archive: []
  remove: []
  prefetch: []
  focus: []
}>()

const meta = computed(() => SEVERITY_META[props.item.severity])
const archived = computed(() => props.item.archivedAt !== null)
const unread = computed(() => !props.item.read && !archived.value)
const stateLabel = computed(() => `${meta.value.label}. ${archived.value ? 'Archived' : unread.value ? 'Unread' : 'Read'}.`)
const locked = computed(() => !canDelete(props.item))
</script>

<template>
  <article
    :data-id="item.id"
    :aria-expanded="expanded"
    :aria-current="active || undefined"
    tabindex="0"
    class="border-l-4 bg-default transition-colors outline-none [contain-intrinsic-size:auto_76px] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
    :class="[meta.edge, selected ? 'bg-primary/5' : '', active ? 'bg-elevated/50' : '']"
    @pointerenter="emit('prefetch')"
    @focus="emit('focus')"
    @keydown.enter.self.prevent="emit('toggle')"
  >
    <div class="flex items-start gap-3 px-3 py-3">
      <label class="flex h-6 shrink-0 items-center">
        <input
          type="checkbox"
          class="size-4 cursor-pointer accent-primary"
          :checked="selected"
          :aria-label="`Select: ${item.title}`"
          @click.stop="emit('select', $event)"
          @keydown.space.stop
        >
      </label>
      <UIcon :name="meta.icon" class="mt-0.5 size-5 shrink-0" :class="meta.text" />
      <button
        type="button"
        class="min-w-0 flex-1 rounded text-left focus-visible:outline-2 focus-visible:outline-primary"
        :aria-label="`${stateLabel} ${item.title}`"
        @click="emit('toggle')"
      >
        <span class="flex items-center gap-2">
          <span class="truncate text-sm" :class="unread ? 'font-semibold text-highlighted' : 'text-default'">{{ item.title }}</span>
          <span v-if="unread" class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        </span>
        <span class="line-clamp-1 text-xs text-muted">{{ item.body }}</span>
      </button>
      <time
        class="mt-0.5 shrink-0 text-xs whitespace-nowrap text-muted"
        :datetime="item.createdAt"
        :title="exactTime(item.createdAt)"
      >{{ relativeTime(item.createdAt, now) }}</time>
      <div class="flex shrink-0 gap-0.5">
        <UTooltip :text="unread ? 'Mark as read (r)' : 'Mark as unread (r)'">
          <UButton
            :icon="unread ? 'i-lucide-mail-open' : 'i-lucide-mail'"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="unread ? 'Mark as read' : 'Mark as unread'"
            :disabled="archived"
            @click.stop="emit('read')"
          />
        </UTooltip>
        <UTooltip :text="archived ? 'Move back to inbox (e)' : 'Archive (e)'">
          <UButton
            :icon="archived ? 'i-lucide-archive-restore' : 'i-lucide-archive'"
            color="neutral"
            variant="ghost"
            size="xs"
            :aria-label="archived ? 'Move back to inbox' : 'Archive'"
            @click.stop="emit('archive')"
          />
        </UTooltip>
        <UTooltip :text="locked ? 'Read it first to delete it' : 'Delete permanently (#)'">
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="xs"
            aria-label="Delete permanently"
            :disabled="locked"
            @click.stop="emit('remove')"
          />
        </UTooltip>
      </div>
    </div>
    <template v-if="expanded">
      <div v-if="detailLoading && !detail" class="flex flex-col gap-2 border-t border-default p-4" aria-busy="true">
        <USkeleton class="h-4 w-2/3" />
        <USkeleton class="h-4 w-1/2" />
        <USkeleton class="h-4 w-1/3" />
      </div>
      <NotificationDetailPanel v-else-if="detail" :detail="detail" />
      <p v-else class="border-t border-default p-4 text-sm text-muted">
        We could not load the details. Close this and try again.
      </p>
    </template>
  </article>
</template>
