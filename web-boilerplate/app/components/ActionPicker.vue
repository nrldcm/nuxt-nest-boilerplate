<script setup lang="ts">
/** Chooses permissions by what they mean. The chosen ones stay readable under the list, also on a phone. */
const model = defineModel<string[]>({ required: true })

defineProps<{
  items: ActionItem[][]
  labelOf: (code: string) => string
  loading?: boolean
  disabled?: boolean
}>()

const summary = computed(() => model.value.length === 1 ? '1 action chosen' : `${model.value.length} actions chosen`)
</script>

<template>
  <div class="flex flex-col gap-2">
    <USelectMenu
      v-if="!disabled"
      v-model="model"
      :items="items"
      value-key="value"
      multiple
      :loading="loading"
      :filter-fields="['label', 'value', 'group']"
      :search-input="{ placeholder: 'Search, for example delete' }"
      placeholder="Choose one or more actions"
      :aria-label="model.length ? `Actions, ${summary}` : 'Actions'"
      :ui="{ itemDescription: 'font-mono text-xs' }"
      class="w-full"
    >
      <span v-if="model.length" class="truncate">{{ summary }}</span>
      <span v-else class="truncate text-dimmed">Choose one or more actions</span>
    </USelectMenu>

    <ul v-if="model.length" class="flex flex-wrap gap-1.5" aria-label="Chosen actions">
      <li
        v-for="code in model"
        :key="code"
        class="flex min-w-0 items-center gap-1 rounded-md bg-elevated ps-2.5 pe-1 py-1"
        :class="{ 'pe-2.5': disabled }"
      >
        <span class="min-w-0">
          <span class="block text-sm text-highlighted">{{ labelOf(code) }}</span>
          <code class="block font-mono text-xs text-muted break-all">{{ code }}</code>
        </span>
        <UButton
          v-if="!disabled"
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="`Remove ${labelOf(code)}`"
          @click="model = model.filter(item => item !== code)"
        />
      </li>
    </ul>
  </div>
</template>
