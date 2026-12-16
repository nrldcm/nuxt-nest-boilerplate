<script setup lang="ts">
withDefaults(defineProps<{
  /** One card per entry, each holding that many fields. */
  sections?: number[]
  /** Start with a summary card: name, address, badges and a few facts. */
  summary?: boolean
  /** Fields side by side from the small breakpoint up. */
  columns?: 1 | 2
  /** Show the section menu of the settings and profile pages next to the cards. */
  nav?: boolean
}>(), { sections: () => [3], columns: 1 })
</script>

<template>
  <div
    aria-hidden="true"
    class="flex flex-1 flex-col gap-4 sm:gap-6"
    :class="nav ? 'lg:flex-row lg:items-start lg:gap-8' : ''"
  >
    <template v-if="nav">
      <SkeletonBlock class="h-8 w-full lg:hidden" />
      <div class="hidden w-52 shrink-0 flex-col gap-5 lg:flex">
        <div v-for="g in 2" :key="g" class="flex flex-col gap-2">
          <SkeletonBlock class="mx-2.5 h-3 w-20" />
          <SkeletonBlock v-for="n in 2" :key="n" class="h-8 w-full" />
        </div>
      </div>
    </template>

    <div class="flex min-w-0 flex-1 flex-col gap-4 sm:gap-6">
      <div v-if="summary" class="flex flex-col gap-4 rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6">
        <div class="flex flex-col gap-2">
          <SkeletonBlock class="h-5 w-48" />
          <SkeletonBlock class="h-4 w-64 max-w-full" />
        </div>
        <div class="flex flex-wrap gap-2">
          <SkeletonBlock v-for="n in 3" :key="n" class="h-5 w-16 rounded-full" />
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <div v-for="n in 3" :key="n" class="flex flex-col gap-1.5">
            <SkeletonBlock class="h-3.5 w-20" />
            <SkeletonBlock class="h-4 w-32" />
          </div>
        </div>
      </div>

      <div
        v-for="(fields, s) in sections"
        :key="s"
        class="flex flex-col gap-4 rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6"
      >
        <div class="flex flex-col gap-2">
          <SkeletonBlock class="h-5 w-32" />
          <SkeletonBlock class="h-4 w-72 max-w-full" />
        </div>
        <div class="grid gap-4" :class="columns === 2 ? 'sm:grid-cols-2' : ''">
          <div v-for="n in fields" :key="n" class="flex flex-col gap-1.5">
            <SkeletonBlock class="h-4 w-24" />
            <SkeletonBlock class="h-8 w-full" />
          </div>
        </div>
        <SkeletonBlock class="h-8 w-28" />
      </div>
    </div>
  </div>
</template>
