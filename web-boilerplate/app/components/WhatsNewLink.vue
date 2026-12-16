<script setup lang="ts">
defineProps<{ collapsed?: boolean }>()

const { label, isNew } = useWhatsNew()
</script>

<template>
  <NuxtLink
    v-if="label"
    to="/whats-new"
    class="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted hover:text-highlighted focus-visible:ring-2 focus-visible:ring-primary"
    :class="collapsed ? 'justify-center' : ''"
    :aria-label="isNew ? `What's new, version ${label}, there is something new` : `What's new, version ${label}`"
    :title="`What's new (${label})`"
    data-testid="whats-new-link"
  >
    <span class="relative inline-flex">
      <UIcon name="i-lucide-sparkles" class="size-4" aria-hidden="true" />
      <span
        v-if="isNew && collapsed"
        class="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary"
        data-testid="whats-new-dot"
        aria-hidden="true"
      />
    </span>
    <template v-if="!collapsed">
      <span data-testid="whats-new-version">{{ label }}</span>
      <span
        v-if="isNew"
        class="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[0.65rem] font-medium text-primary"
        data-testid="whats-new-dot"
      >
        <span class="size-1.5 rounded-full bg-primary" aria-hidden="true" />
        New
      </span>
    </template>
  </NuxtLink>
</template>
