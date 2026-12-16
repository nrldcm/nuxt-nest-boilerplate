<script setup lang="ts">
withDefaults(defineProps<{
  rows?: number
  /** What sits before the text. */
  leading?: 'none' | 'avatar' | 'icon' | 'select'
  /** What sits after the text. */
  trailing?: 'none' | 'time' | 'button' | 'buttons'
  /** Lines of text per row. */
  lines?: 1 | 2 | 3
  /** Draw the list in a rounded frame, like the approvals and notification lists. */
  framed?: boolean
  /** Rows sized like a small popover list. */
  compact?: boolean
}>(), { rows: 5, leading: 'none', trailing: 'none', lines: 2, framed: true })
</script>

<template>
  <div
    aria-hidden="true"
    class="flex flex-col divide-y divide-default overflow-hidden"
    :class="framed ? 'rounded-lg ring ring-default' : ''"
  >
    <div
      v-for="r in rows"
      :key="r"
      class="flex items-center gap-3"
      :class="compact ? 'px-3 py-2.5' : framed ? 'p-3 sm:px-4 sm:py-3.5' : 'py-3'"
    >
      <SkeletonBlock v-if="leading === 'select'" class="size-4 shrink-0" />
      <SkeletonBlock v-if="leading === 'avatar'" class="size-8 shrink-0 rounded-full" />
      <SkeletonBlock v-else-if="leading === 'icon' || leading === 'select'" class="size-5 shrink-0 rounded-full" />
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <SkeletonBlock class="h-4 w-1/2" />
        <SkeletonBlock v-if="lines >= 2" class="h-3 w-3/4" />
        <SkeletonBlock v-if="lines >= 3" class="h-3 w-2/3" />
      </div>
      <SkeletonBlock v-if="trailing === 'time'" class="h-3 w-12 shrink-0" />
      <SkeletonBlock v-else-if="trailing === 'button'" class="size-8 shrink-0" />
      <div v-else-if="trailing === 'buttons'" class="flex shrink-0 gap-2">
        <SkeletonBlock class="h-8 w-20" />
        <SkeletonBlock class="hidden h-8 w-20 sm:block" />
      </div>
    </div>
  </div>
</template>
