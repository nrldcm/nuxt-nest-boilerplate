<script setup lang="ts">
import { passwordRules, scorePassword } from '#shared/validation/password'

const props = defineProps<{
  password: string
  personal?: readonly string[]
}>()

const rules = computed(() => passwordRules(props.password))
const result = computed(() => scorePassword(props.password, props.personal))
const colors = ['bg-error', 'bg-error', 'bg-warning', 'bg-success', 'bg-success'] as const
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="password-strength">
    <div class="flex items-center gap-2">
      <div
        class="flex h-1.5 flex-1 gap-1"
        role="meter"
        aria-label="Password strength"
        aria-valuemin="0"
        aria-valuemax="4"
        :aria-valuenow="result.score"
        :aria-valuetext="result.label"
      >
        <span
          v-for="n in 4"
          :key="n"
          class="h-full flex-1 rounded-full bg-accented transition-colors"
          :class="password && n <= result.score ? colors[result.score] : ''"
        />
      </div>
      <span class="w-16 text-right text-xs text-muted" aria-live="polite">{{ password ? result.label : '' }}</span>
    </div>
    <ul class="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
      <li
        v-for="rule in rules"
        :key="rule.id"
        class="flex items-center gap-1.5"
        :class="rule.met ? 'text-success' : 'text-muted'"
      >
        <UIcon :name="rule.met ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-3.5 shrink-0" />
        <span>{{ rule.label }}</span>
        <span class="sr-only">{{ rule.met ? 'met' : 'not met' }}</span>
      </li>
    </ul>
  </div>
</template>
