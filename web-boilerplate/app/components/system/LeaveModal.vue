<script setup lang="ts">
defineProps<{
  what?: string
}>()

const open = defineModel<boolean>('open', { default: false })

defineEmits<{
  leave: []
}>()
</script>

<template>
  <ConfirmModal
    v-model:open="open"
    title="Leave without saving?"
    :description="`Your ${what ?? 'changes'} have not been saved. If you leave now they are lost.`"
    confirm-label="Leave"
    color="warning"
    @confirm="$emit('leave')"
  />
</template>
