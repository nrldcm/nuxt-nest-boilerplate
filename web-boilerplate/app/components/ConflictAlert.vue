<script setup lang="ts">
defineProps<{
  what?: string
}>()

defineEmits<{
  reload: []
}>()
</script>

<template>
  <UAlert
    color="warning"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    title="Someone else changed this record"
    :description="`The ${what ?? 'record'} was modified while you were editing. Reload to see the latest version; your unsaved changes will be discarded.`"
    :actions="[{ label: 'Reload', color: 'warning', variant: 'solid', onClick: () => $emit('reload') }]"
  />
</template>
