<script setup lang="ts">
withDefaults(defineProps<{
  title: string
  description?: string
  icon?: string
  wide?: boolean
}>(), { icon: 'i-lucide-shield-check' })
</script>

<template>
  <UCard class="w-full" :class="wide ? 'max-w-md' : 'max-w-sm'" :ui="{ body: 'flex flex-col gap-5' }">
    <div class="flex flex-col items-center gap-2 text-center">
      <span class="flex size-10 items-center justify-center rounded-lg bg-primary">
        <UIcon :name="icon" class="size-5 text-inverted" />
      </span>
      <h1 class="text-xl font-semibold text-highlighted">
        {{ title }}
      </h1>
      <p v-if="description" class="text-sm text-muted">
        {{ description }}
      </p>
    </div>
    <slot />
  </UCard>
</template>
