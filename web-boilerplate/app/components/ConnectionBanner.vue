<script setup lang="ts">
const { nextTryIn, trying, tryNow } = useReconnect()
</script>

<template>
  <div class="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-highlighted" role="status" aria-live="polite">
    <UIcon name="i-lucide-wifi-off" class="size-4 shrink-0 text-warning" aria-hidden="true" />
    <span>Connection lost.</span>
    <span class="text-muted">{{ trying ? 'Connecting…' : `Retrying in ${nextTryIn}s` }}</span>
    <UButton
      label="Try now"
      size="xs"
      color="neutral"
      variant="outline"
      :loading="trying"
      @click="tryNow"
    />
  </div>
</template>
