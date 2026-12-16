<script setup lang="ts">
defineProps<{
  collapsed?: boolean
}>()
</script>

<template>
  <NuxtLink to="/" class="flex items-center gap-2 px-1.5 py-1 rounded-md hover:bg-elevated/50">
    <span class="size-7 shrink-0 rounded-md bg-primary flex items-center justify-center">
      <UIcon name="i-lucide-shield-check" class="size-4 text-inverted" />
    </span>
    <span v-if="!collapsed" class="font-semibold text-highlighted truncate">Console</span>
  </NuxtLink>
</template>
