<script setup lang="ts">
import { useLocalStorage } from '@vueuse/core'

const { upcoming } = useSystemStatus()
const now = useNow({ interval: 15_000 })
const dismissed = useLocalStorage<Record<string, number>>('dismissed-activities', {})
const detail = ref<string | null>(null)

const banners = computed(() => visibleBanners(upcoming.value, dismissed.value, now.value.getTime()))
const first = computed(() => banners.value[0])

const text = computed(() => first.value ? bannerText(first.value, now.value.getTime()) : '')

function dismiss() {
  if (first.value) dismissed.value = { ...dismissed.value, [first.value.key]: now.value.getTime() }
}
</script>

<template>
  <div
    v-if="first"
    role="status"
    class="flex items-center gap-3 border-b border-default px-4 py-2 text-sm"
    :class="first.activity.impact === 'unavailable' || first.kind === 'progress' ? 'bg-warning/10 text-highlighted' : 'bg-info/10 text-highlighted'"
  >
    <UIcon :name="first.kind === 'progress' ? 'i-lucide-loader' : 'i-lucide-megaphone'" class="size-4 shrink-0" />
    <p class="min-w-0 flex-1 truncate" :title="text">
      {{ text }}
    </p>
    <UButton
      label="Details"
      variant="link"
      color="neutral"
      size="xs"
      @click="detail = first.key"
    />
    <UButton
      icon="i-lucide-x"
      variant="ghost"
      color="neutral"
      size="xs"
      aria-label="Dismiss notice"
      @click="dismiss"
    />
    <UModal
      :open="detail !== null"
      :title="first.activity.title"
      :description="formatDateTime(first.activity.startsAt)"
      @update:open="detail = null"
    >
      <template #body>
        <p class="text-sm">
          {{ first.activity.message }}
        </p>
        <p v-if="first.activity.endsAt" class="mt-2 text-xs text-muted">
          Expected to finish around {{ formatDateTime(first.activity.endsAt) }}.
        </p>
      </template>
    </UModal>
  </div>
</template>
