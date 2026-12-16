<script setup lang="ts">
withDefaults(defineProps<{
  /**
   * stat: one number card, like the dashboard tiles.
   * summary: a card with four figures.
   * chart: a card with a title and a chart area; give the chart's height in `chartClass`.
   * list: a card with a title and a few rows of text.
   */
  kind?: 'stat' | 'summary' | 'chart' | 'list'
  chartClass?: string
  rows?: number
}>(), { kind: 'stat', chartClass: 'h-44', rows: 5 })
</script>

<template>
  <div
    v-if="kind === 'stat'"
    aria-hidden="true"
    class="flex flex-col gap-3 rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6"
  >
    <div class="flex items-center gap-3">
      <SkeletonBlock class="size-10 shrink-0 rounded-full" />
      <SkeletonBlock class="h-3 w-20" />
    </div>
    <SkeletonBlock class="h-8 w-16" />
  </div>

  <div v-else aria-hidden="true" class="flex flex-col rounded-lg bg-default ring ring-default">
    <div class="border-b border-default px-4 py-4 sm:px-6">
      <SkeletonBlock class="h-3 w-40" />
    </div>
    <div v-if="kind === 'summary'" class="flex flex-col gap-4 p-4 sm:p-6">
      <div class="grid grid-cols-2 gap-3">
        <div v-for="n in 4" :key="n" class="flex flex-col gap-1.5">
          <SkeletonBlock class="h-4 w-16" />
          <SkeletonBlock class="h-6 w-20" />
        </div>
      </div>
    </div>
    <div v-else-if="kind === 'chart'" class="p-4 sm:p-6">
      <SkeletonBlock class="w-full" :class="chartClass" />
    </div>
    <div v-else class="flex flex-col divide-y divide-default">
      <div v-for="n in rows" :key="n" class="flex items-center justify-between gap-3 px-4 py-3">
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <SkeletonBlock class="h-4 w-2/5" />
          <SkeletonBlock class="h-3 w-3/5" />
        </div>
        <SkeletonBlock class="h-5 w-16 rounded-full" />
      </div>
    </div>
  </div>
</template>
