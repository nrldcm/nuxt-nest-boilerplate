<script setup lang="ts">
export interface SkeletonColumn {
  /** The real column title, so the header does not change when the data arrives. */
  label?: string
  /** What the cell holds: plain text (default), a person with an avatar, a badge, or row buttons. */
  kind?: 'text' | 'short' | 'person' | 'badge' | 'actions'
}

withDefaults(defineProps<{
  columns: SkeletonColumn[]
  rows?: number
  /** Also reserve the room of the pagination bar under the table. */
  pager?: boolean
}>(), { rows: 8 })
</script>

<template>
  <div aria-hidden="true" class="flex flex-1 flex-col gap-4 sm:gap-6">
    <div class="relative w-full shrink-0 overflow-auto">
      <table class="w-full min-w-full table-fixed border-separate border-spacing-0">
        <thead>
          <tr class="bg-elevated/50">
            <th
              v-for="(column, c) in columns"
              :key="c"
              scope="col"
              class="h-12 border-y border-default px-4 py-2 text-left text-sm font-semibold whitespace-nowrap text-highlighted first:rounded-l-lg first:border-l last:rounded-r-lg last:border-r"
            >
              {{ column.label }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r">
            <td
              v-for="(column, c) in columns"
              :key="c"
              class="h-16 border-b border-default p-4"
              :class="{ 'border-b-0': r === rows }"
            >
              <div v-if="column.kind === 'person'" class="flex items-center gap-3">
                <SkeletonBlock class="size-8 shrink-0 rounded-full" />
                <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                  <SkeletonBlock class="h-3.5 w-3/4" />
                  <SkeletonBlock class="h-3 w-1/2" />
                </div>
              </div>
              <SkeletonBlock v-else-if="column.kind === 'badge'" class="h-5 w-16 rounded-full" />
              <div v-else-if="column.kind === 'actions'" class="flex justify-end gap-1">
                <SkeletonBlock class="size-8" />
              </div>
              <SkeletonBlock v-else-if="column.kind === 'short'" class="h-4 w-1/3" />
              <SkeletonBlock v-else class="h-4 w-3/4" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="pager" class="mt-auto flex items-center justify-between gap-3 border-t border-default pt-4">
      <SkeletonBlock class="h-4 w-24" />
      <SkeletonBlock class="h-8 w-48" />
    </div>
  </div>
</template>
