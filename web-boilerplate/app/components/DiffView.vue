<script setup lang="ts">
const props = defineProps<{
  details: Record<string, unknown> | null
}>()

const rows = computed(() => buildDiff(props.details))

function show(value: unknown): string {
  if (value === undefined) return '-'
  if (typeof value === 'string') return value
  return prettyJson(value)
}
</script>

<template>
  <div v-if="rows" class="flex flex-col gap-2">
    <div
      v-for="item in rows"
      :key="item.key"
      class="rounded-md border border-default overflow-hidden"
    >
      <div class="px-3 py-1.5 text-xs font-medium bg-elevated/50 border-b border-default flex items-center gap-2">
        <span class="text-highlighted">{{ item.key }}</span>
        <UBadge
          v-if="!item.changed"
          label="unchanged"
          color="neutral"
          variant="subtle"
        />
      </div>
      <div class="grid sm:grid-cols-2 text-xs font-mono">
        <pre class="p-3 whitespace-pre-wrap break-all bg-error/10 sm:border-r border-default">{{ show(item.before) }}</pre>
        <pre class="p-3 whitespace-pre-wrap break-all bg-success/10">{{ show(item.after) }}</pre>
      </div>
    </div>
  </div>
  <JsonView v-else :value="details" />
</template>
