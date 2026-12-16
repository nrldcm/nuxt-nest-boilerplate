<script setup lang="ts">
const props = withDefaults(defineProps<{
  /** What is loading, in plain words and lower case, for example "users". Read out to screen reader users. */
  label: string
  /** First load: nothing to show yet. Shows the placeholder after a short delay. */
  loading?: boolean
  /** A newer result is on its way while an older one is on screen. Dims the content and shows a thin bar. */
  refreshing?: boolean
  /** The load failed. Shown with a Retry button. */
  error?: unknown
  /** The load worked and there is nothing to list. */
  empty?: boolean
  emptyTitle?: string
  emptyText?: string
  emptyIcon?: string
  /** Set to false on all but one region of a page, so the page makes one announcement, not several. */
  announce?: boolean
}>(), {
  emptyTitle: 'Nothing here yet',
  emptyIcon: 'i-lucide-inbox',
  announce: true
})

const emit = defineEmits<{
  retry: []
}>()

const skeletonShown = useSkeletonGate(() => !!props.loading)
const refreshShown = useSkeletonGate(() => !!props.refreshing, { minimum: 300 })

const view = computed<'wait' | 'skeleton' | 'error' | 'empty' | 'content'>(() => {
  if (props.loading) return skeletonShown.value ? 'skeleton' : 'wait'
  if (skeletonShown.value) return 'skeleton'
  if (props.error) return 'error'
  if (props.empty) return 'empty'
  return 'content'
})

const busy = computed(() => !!props.loading || !!props.refreshing)
const visibleBusy = computed(() => skeletonShown.value || refreshShown.value)

const heard = ref(false)
const message = computed(() => {
  if (visibleBusy.value) return `Loading ${props.label}`
  return heard.value ? `Finished loading ${props.label}` : ''
})
watch(visibleBusy, (value) => {
  if (value) heard.value = true
})

const root = useTemplateRef<HTMLElement>('root')

function retry() {
  // The Retry button is replaced by the placeholder, so hold keyboard focus on the region instead of losing it.
  root.value?.focus({ preventScroll: true })
  emit('retry')
}
</script>

<template>
  <div
    ref="root"
    tabindex="-1"
    class="relative flex flex-1 flex-col outline-none"
    :aria-busy="busy"
  >
    <p v-if="announce" class="sr-only" role="status">
      {{ message }}
    </p>

    <!-- eslint-disable-next-line better-tailwindcss/no-unknown-classes -->
    <div v-if="refreshShown && (view === 'content' || view === 'empty')" class="refresh-bar absolute inset-x-0 -top-2 z-10 h-0.5" aria-hidden="true" />

    <slot v-if="view === 'skeleton'" name="skeleton" />

    <ErrorState
      v-else-if="view === 'error'"
      :error="error"
      role="alert"
      @retry="retry"
    />

    <slot v-else-if="view === 'empty'" name="empty">
      <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-accented p-10 text-center">
        <UIcon :name="emptyIcon" class="size-6 text-muted" />
        <p class="text-sm font-medium text-highlighted">
          {{ emptyTitle }}
        </p>
        <p v-if="emptyText" class="text-xs text-muted">
          {{ emptyText }}
        </p>
        <slot name="empty-actions" />
      </div>
    </slot>

    <div
      v-else-if="view === 'content'"
      class="flex flex-1 flex-col gap-4 transition-opacity duration-200 sm:gap-6"
      :class="refreshShown ? 'opacity-60' : ''"
    >
      <slot />
    </div>
  </div>
</template>
