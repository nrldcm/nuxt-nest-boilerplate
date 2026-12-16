<script setup lang="ts">
import type { AuditTrailChange } from '#shared/types/api'

const props = withDefaults(defineProps<{
  entry: AuditTrailChange
  /** Rows shown before the rest are folded away. */
  collapseAfter?: number
  /** The current moment, so a test can fix how long ago things were. */
  now?: number
}>(), { collapseAfter: 4, now: undefined })

const expanded = ref(false)
const bodyId = useId()

const folds = computed(() => props.entry.changes.length > props.collapseAfter)
const shown = computed(() => folds.value && !expanded.value ? props.entry.changes.slice(0, props.collapseAfter) : props.entry.changes)
const hidden = computed(() => props.entry.changes.length - shown.value.length)
const where = computed(() => whereText(props.entry))
const relative = computed(() => relativeTime(props.entry.at, props.now))
const exact = computed(() => exactTime(props.entry.at))
const refused = computed(() => props.entry.outcome !== 'success')
const tableLabel = computed(() => props.entry.target ? `Changes to ${props.entry.target.label}` : 'Changes')
</script>

<template>
  <li class="flex gap-3 rounded-lg p-3 ring ring-default sm:p-4" :data-outcome="entry.outcome">
    <span class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated text-muted" aria-hidden="true">
      <UIcon :name="targetIcon(entry.target?.type ?? entry.action.split(':')[0])" class="size-4" />
    </span>

    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <p class="text-sm font-medium break-words text-highlighted">
        {{ entry.summary }}
      </p>

      <p class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>By {{ entry.actor.name }}</span>
        <time :datetime="entry.at" :title="exact">
          {{ relative }}<span class="sr-only"> ({{ exact }})</span>
        </time>
        <span v-if="where">{{ where }}</span>
        <UBadge
          v-if="refused"
          :color="entry.outcome === 'denied' ? 'warning' : 'error'"
          variant="subtle"
          size="sm"
        >
          {{ outcomeLabel(entry.outcome) }}
        </UBadge>
      </p>

      <div v-if="entry.changes.length" :id="bodyId" class="flex flex-col gap-1.5">
        <AuditChangeTable :changes="shown" :label="tableLabel" />
        <UButton
          v-if="folds"
          :label="expanded ? 'Show fewer' : `Show ${hidden} more ${hidden === 1 ? 'change' : 'changes'}`"
          :icon="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :aria-expanded="expanded"
          :aria-controls="bodyId"
          color="neutral"
          variant="ghost"
          size="xs"
          class="self-start"
          @click="expanded = !expanded"
        />
      </div>
    </div>
  </li>
</template>
