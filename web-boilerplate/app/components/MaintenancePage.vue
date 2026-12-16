<script setup lang="ts">
const { maintenance, refresh } = useSystemStatus()
const now = useNow({ interval: 30_000 })
const checking = ref(false)

const eta = computed(() => maintenance.value?.endsAt ? new Date(maintenance.value.endsAt) : null)
const remaining = computed(() => eta.value && eta.value.getTime() > now.value.getTime() ? countdown(eta.value, now.value.getTime()) : null)

async function check() {
  if (checking.value) return
  checking.value = true
  await refresh()
  checking.value = false
  if (!maintenance.value?.active) reloadNuxtApp({ persistState: false })
}
</script>

<template>
  <main class="flex min-h-screen items-center justify-center bg-elevated/25 p-4">
    <UCard class="w-full max-w-md" :ui="{ body: 'flex flex-col items-center gap-4 text-center' }">
      <span class="flex size-12 items-center justify-center rounded-full bg-warning/10">
        <UIcon name="i-lucide-wrench" class="size-6 text-warning" />
      </span>
      <h1 class="text-xl font-semibold text-highlighted">
        We will be right back
      </h1>
      <p class="text-sm text-muted" role="status">
        {{ maintenance?.message || 'We are making improvements. Please check back soon.' }}
      </p>
      <p v-if="eta" class="text-sm text-default">
        <template v-if="remaining">
          Expected back in about {{ remaining }}
        </template>
        <template v-else>
          Expected back any moment
        </template>
        <span class="block text-xs text-muted">{{ formatDateTime(maintenance?.endsAt) }}</span>
      </p>
      <UButton
        label="Check again"
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="outline"
        :loading="checking"
        @click="check"
      />
    </UCard>
  </main>
</template>
