<script setup lang="ts">
const { nextTryIn, trying, tryNow } = useReconnect()
</script>

<template>
  <main class="flex min-h-screen items-center justify-center bg-elevated/25 p-4">
    <UCard class="w-full max-w-md" :ui="{ body: 'flex flex-col items-center gap-4 text-center' }">
      <span class="flex size-12 items-center justify-center rounded-full bg-warning/10">
        <UIcon name="i-lucide-wifi-off" class="size-6 text-warning" />
      </span>
      <h1 class="text-xl font-semibold text-highlighted">
        Can't connect
      </h1>
      <p class="text-sm text-muted">
        We'll keep trying and bring you back.
      </p>
      <p class="text-sm text-default" role="status" aria-live="polite">
        {{ trying ? 'Connecting…' : `Retrying in ${nextTryIn}s` }}
      </p>
      <UButton
        label="Try now"
        icon="i-lucide-refresh-cw"
        :loading="trying"
        @click="tryNow"
      />
    </UCard>
  </main>
</template>
