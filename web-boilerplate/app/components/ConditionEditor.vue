<script setup lang="ts">
const model = defineModel<string>({ default: '' })

defineProps<{
  error?: string
  rows?: number
  disabled?: boolean
}>()

const syntax = computed(() => parseJsonObject(model.value))

const example = JSON.stringify({
  all: [
    { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } },
    { attr: 'env.localHour', op: 'gte', value: 8 }
  ]
}, null, 2)

function format() {
  if (syntax.value.ok && syntax.value.value !== null) model.value = prettyJson(syntax.value.value)
}
</script>

<template>
  <div class="flex flex-col gap-2 w-full">
    <UTextarea
      v-model="model"
      :rows="rows ?? 6"
      autoresize
      class="w-full font-mono"
      :ui="{ base: 'font-mono text-xs' }"
      placeholder="Leave empty for no condition"
      spellcheck="false"
      aria-label="Condition as text"
      :disabled="disabled"
      :color="!syntax.ok || error ? 'error' : undefined"
    />
    <div class="flex items-center justify-between gap-2 text-xs">
      <span v-if="!syntax.ok" class="text-error">Invalid JSON: {{ syntax.error }}</span>
      <span v-else-if="error" class="text-error">{{ error }}</span>
      <span v-else class="text-muted">
        {{ syntax.value === null ? 'No condition' : 'Valid JSON, checked against the attribute catalog on save' }}
      </span>
      <div v-if="!disabled" class="flex gap-1">
        <UButton
          label="Example"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="model = example"
        />
        <UButton
          label="Format"
          size="xs"
          color="neutral"
          variant="ghost"
          :disabled="!syntax.ok || syntax.value === null"
          @click="format"
        />
      </div>
    </div>
  </div>
</template>
