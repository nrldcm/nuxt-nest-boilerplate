<script setup lang="ts">
const props = defineProps<{
  value: string | number
  kind?: 'user' | 'outcome' | 'http' | 'effect' | 'flag'
}>()

type Color = 'success' | 'error' | 'warning' | 'neutral' | 'info' | 'primary'

const color = computed<Color>(() => {
  const value = String(props.value)
  switch (props.kind) {
    case 'user':
      return ({ active: 'success', suspended: 'error', pending: 'warning' } as Record<string, Color>)[value] ?? 'neutral'
    case 'outcome':
      return ({ success: 'success', denied: 'warning', failure: 'error' } as Record<string, Color>)[value] ?? 'neutral'
    case 'effect':
      return value === 'allow' ? 'success' : 'error'
    case 'http': {
      const code = Number(value)
      if (code >= 500) return 'error'
      if (code >= 400) return 'warning'
      if (code >= 300) return 'info'
      return 'success'
    }
    default:
      return 'neutral'
  }
})
/** The words of the policy form; the API keeps "deny". */
const text = computed(() => props.kind === 'effect' && props.value === 'deny' ? 'Block' : props.value)
</script>

<template>
  <UBadge :color="color" variant="subtle" class="capitalize">
    {{ text }}
  </UBadge>
</template>
