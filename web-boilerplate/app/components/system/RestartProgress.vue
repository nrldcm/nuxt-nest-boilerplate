<script setup lang="ts">
import type { RestartView } from '~/utils/system-restart'

const props = defineProps<{
  view: RestartView
  serviceLabel: string
}>()

defineEmits<{
  dismiss: []
}>()

const message = computed(() => restartMessage(props.view))
const settled = computed(() => isSettled(props.view))
const icon = computed(() => ({
  info: 'i-lucide-loader-circle',
  success: 'i-lucide-circle-check',
  warning: 'i-lucide-triangle-alert',
  error: 'i-lucide-circle-x'
})[message.value.color])
const seconds = computed(() => Math.round(props.view.elapsedMs / 1000))
</script>

<template>
  <section aria-labelledby="restart-progress-title" class="flex flex-col gap-3 rounded-lg p-4 ring ring-default">
    <div class="flex items-start gap-3">
      <UIcon
        :name="icon"
        class="mt-0.5 size-5 shrink-0"
        :class="[settled ? '' : 'animate-spin motion-reduce:animate-none', message.color === 'success' ? 'text-success' : message.color === 'error' ? 'text-error' : 'text-info']"
        aria-hidden="true"
      />
      <div class="min-w-0 flex-1">
        <h2 id="restart-progress-title" class="text-sm font-semibold text-highlighted">
          {{ serviceLabel }} restart: {{ message.title }}
        </h2>
        <!-- One live region, so screen readers hear each change once. -->
        <p class="text-sm text-muted" role="status" aria-live="polite">
          {{ message.text }}
        </p>
      </div>
      <UButton
        v-if="settled"
        label="Dismiss"
        color="neutral"
        variant="ghost"
        size="sm"
        @click="$emit('dismiss')"
      />
    </div>

    <UProgress
      :model-value="view.back"
      :max="view.expected"
      :color="message.color === 'error' ? 'error' : message.color === 'success' ? 'success' : 'primary'"
      :aria-label="`${view.back} of ${view.expected} servers back online`"
    />

    <ul class="flex flex-col divide-y divide-default text-sm" aria-label="Servers being restarted">
      <li v-for="target in view.targets" :key="target.id" class="flex flex-wrap items-center justify-between gap-2 py-1.5">
        <span class="font-mono text-xs break-all">{{ target.name }}</span>
        <UBadge
          :label="target.phase === 'stopped' && view.outcome === 'finished' ? 'Restarted' : PHASE_LABELS[target.phase]"
          :color="target.phase === 'cancelled' ? 'error' : target.phase === 'stopped' ? 'success' : 'neutral'"
          variant="subtle"
        />
      </li>
    </ul>
    <p v-if="!settled" class="text-xs text-muted">
      {{ seconds }} s so far. You can leave this page open; it keeps checking.
    </p>
  </section>
</template>
