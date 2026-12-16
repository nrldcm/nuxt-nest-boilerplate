<script setup lang="ts">
import type { ConfigChange } from '#shared/types/system-console'

const props = withDefaults(defineProps<{
  changes: ConfigChange[]
  /** Names the two sides for screen readers, for example "Before" and "After". */
  fromLabel?: string
  toLabel?: string
  label?: string
}>(), { fromLabel: 'Old value', toLabel: 'New value', label: 'Changed settings' })

const rows = computed(() => props.changes.map(changeText))
</script>

<template>
  <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default" :aria-label="label">
    <li v-for="row in rows" :key="row.key" class="flex flex-col gap-1 px-3 py-2">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span class="font-mono text-sm font-semibold break-all text-highlighted">{{ row.key }}</span>
        <UBadge
          v-if="row.secret"
          label="Secret"
          color="neutral"
          variant="outline"
        />
      </div>
      <p v-if="row.secret" class="text-xs text-muted">
        {{ row.summary }}
      </p>
      <p v-else class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-xs">
        <span class="rounded bg-error/10 px-1.5 py-0.5 break-all"><span class="sr-only">{{ fromLabel }}: </span>{{ row.from }}</span>
        <UIcon name="i-lucide-arrow-right" class="size-3.5 shrink-0 self-center text-muted" aria-hidden="true" />
        <span class="sr-only">changes to</span>
        <span class="rounded bg-success/10 px-1.5 py-0.5 break-all"><span class="sr-only">{{ toLabel }}: </span>{{ row.to }}</span>
      </p>
    </li>
  </ul>
</template>
