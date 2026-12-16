<script setup lang="ts">
const props = defineProps<{
  error: unknown
}>()

defineEmits<{
  retry: []
}>()

const info = computed(() => describeError(props.error))
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    :title="info.title"
    :description="info.message"
    :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', onClick: () => $emit('retry') }]"
  />
</template>
