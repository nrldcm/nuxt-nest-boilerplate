<script setup lang="ts">
const props = withDefaults(defineProps<{
  /** Days entries are kept; 0 keeps them forever. Nothing is shown until it is known. */
  days: number | null | undefined
  noun?: string
}>(), { noun: 'Entries' })

const text = computed(() => retentionSentence(props.days, props.noun))
</script>

<template>
  <p v-if="text" class="flex items-center gap-1.5 text-xs text-muted">
    <UIcon name="i-lucide-clock" class="size-3.5 shrink-0" aria-hidden="true" />
    {{ text }}
  </p>
</template>
