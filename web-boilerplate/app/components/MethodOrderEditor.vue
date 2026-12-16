<script setup lang="ts">
import type { MfaMethod } from '#shared/types/identity-spec'

const props = defineProps<{
  label: string
  description?: string
  candidates: readonly MfaMethod[]
  /** Shown when the list is empty. */
  emptyText?: string
  disabled?: boolean
}>()

const model = defineModel<MfaMethod[]>({ default: () => [] })

const root = useTemplateRef<HTMLElement>('root')
const dragging = ref<number | null>(null)
const over = ref<number | null>(null)
const announcement = ref('')

const remaining = computed(() => props.candidates.filter(method => !model.value.includes(method)))

function move(from: number, to: number) {
  if (to < 0 || to >= model.value.length || from === to) return
  const next = moveItem(model.value, from, to)
  model.value = next
  announcement.value = `${METHOD_LABELS[next[to]!]} moved to position ${to + 1} of ${next.length}`
  nextTick(() => root.value?.querySelector<HTMLElement>(`[data-method="${next[to]}"] [data-handle]`)?.focus())
}

function remove(index: number) {
  const method = model.value[index]!
  model.value = model.value.filter((_, i) => i !== index)
  announcement.value = `${METHOD_LABELS[method]} removed from the order`
}

function add(method: MfaMethod) {
  model.value = [...model.value, method]
  announcement.value = `${METHOD_LABELS[method]} added at position ${model.value.length}`
}

function onKey(index: number, event: KeyboardEvent) {
  if (props.disabled) return
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(index, index - 1)
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(index, index + 1)
  }
}

function drop(index: number) {
  if (dragging.value !== null) move(dragging.value, index)
  dragging.value = null
  over.value = null
}
</script>

<template>
  <fieldset ref="root" class="min-w-0" :disabled="disabled">
    <legend class="text-sm font-medium text-highlighted">
      {{ label }}
    </legend>
    <p v-if="description" class="mt-1 text-xs text-muted">
      {{ description }}
    </p>

    <slot name="note" />

    <ol v-if="model.length" class="mt-3 flex flex-col gap-2">
      <li
        v-for="(method, index) in model"
        :key="method"
        :data-method="method"
        :draggable="!disabled"
        class="flex items-center gap-2 rounded-md bg-default p-2 sm:gap-3 ring ring-inset transition"
        :class="over === index && dragging !== index ? 'ring-primary' : 'ring-accented'"
        @dragstart="dragging = index"
        @dragover.prevent="over = index"
        @dragleave="over = null"
        @drop.prevent="drop(index)"
        @dragend="dragging = null; over = null"
      >
        <button
          type="button"
          data-handle
          class="flex size-8 shrink-0 cursor-grab items-center justify-center rounded text-muted hover:bg-elevated focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
          :aria-label="`${METHOD_LABELS[method]}, position ${index + 1} of ${model.length}. Use the up and down arrow keys to reorder.`"
          @keydown="onKey(index, $event)"
        >
          <UIcon name="i-lucide-grip-vertical" class="size-4" />
        </button>
        <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-elevated text-xs font-medium">{{ index + 1 }}</span>
        <UIcon :name="METHOD_ICONS[method]" class="size-4 shrink-0 text-muted" />
        <span class="min-w-0 flex-1 text-sm">
          <span class="block truncate">{{ METHOD_LABELS[method] }}</span>
          <span v-if="index === 0" class="block text-xs text-muted">Tried first</span>
        </span>
        <UButton
          icon="i-lucide-arrow-up"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="`Move ${METHOD_LABELS[method]} up`"
          :disabled="disabled || index === 0"
          @click="move(index, index - 1)"
        />
        <UButton
          icon="i-lucide-arrow-down"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="`Move ${METHOD_LABELS[method]} down`"
          :disabled="disabled || index === model.length - 1"
          @click="move(index, index + 1)"
        />
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="`Remove ${METHOD_LABELS[method]}`"
          :disabled="disabled"
          @click="remove(index)"
        />
      </li>
    </ol>
    <p v-else class="mt-3 rounded-md border border-dashed border-accented p-3 text-sm text-muted">
      {{ emptyText ?? 'Nothing chosen yet. Add at least one method.' }}
    </p>

    <div v-if="remaining.length" class="mt-3 flex flex-wrap gap-2">
      <UButton
        v-for="method in remaining"
        :key="method"
        :label="`Add ${METHOD_LABELS[method]}`"
        :icon="METHOD_ICONS[method]"
        color="neutral"
        variant="outline"
        size="xs"
        :disabled="disabled"
        @click="add(method)"
      />
    </div>
    <p class="sr-only" role="status" aria-live="polite">
      {{ announcement }}
    </p>
  </fieldset>
</template>
