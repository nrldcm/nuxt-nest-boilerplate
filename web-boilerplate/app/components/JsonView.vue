<script setup lang="ts">
defineProps<{
  value: unknown
  maxHeight?: string
}>()
</script>

<template>
  <pre
    class="text-xs font-mono bg-elevated/50 border border-default rounded-md p-3 overflow-auto whitespace-pre-wrap break-all"
    :class="maxHeight ?? 'max-h-80'"
  >{{ prettyJson(value) }}</pre>
</template>
