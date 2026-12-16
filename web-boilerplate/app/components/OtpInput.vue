<script setup lang="ts">
const props = withDefaults(defineProps<{
  length?: number
  disabled?: boolean
  invalid?: boolean
  label?: string
  autofocus?: boolean
}>(), { length: 6, label: 'Verification code' })

const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ complete: [code: string] }>()

const inputs = useTemplateRef<HTMLInputElement[]>('inputs')
const digits = computed(() => Array.from({ length: props.length }, (_, index) => model.value[index] ?? ''))

function focusAt(index: number) {
  const target = inputs.value?.[Math.max(0, Math.min(props.length - 1, index))]
  target?.focus()
  target?.select()
}

function commit(value: string) {
  const clean = value.replace(/\D/g, '').slice(0, props.length)
  model.value = clean
  if (clean.length === props.length) emit('complete', clean)
}

function place(index: number, raw: string) {
  const incoming = raw.replace(/\D/g, '')
  if (!incoming) return
  const current = model.value.padEnd(index, ' ').slice(0, index)
  const next = (current + incoming).replace(/ /g, '').slice(0, props.length)
  commit(next)
  focusAt(Math.min(index + incoming.length, props.length - 1))
}

function onInput(index: number, event: Event) {
  const input = event.target as HTMLInputElement
  const value = input.value
  input.value = digits.value[index] ?? ''
  if (value === '') {
    commit(model.value.slice(0, index) + model.value.slice(index + 1))
    return
  }
  place(index, value)
}

function onKeydown(index: number, event: KeyboardEvent) {
  if (event.key === 'Backspace') {
    event.preventDefault()
    if (digits.value[index]) commit(model.value.slice(0, index) + model.value.slice(index + 1))
    else if (index > 0) {
      commit(model.value.slice(0, index - 1) + model.value.slice(index))
      focusAt(index - 1)
    }
  } else if (event.key === 'Delete') {
    event.preventDefault()
    commit(model.value.slice(0, index) + model.value.slice(index + 1))
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    focusAt(index - 1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    focusAt(index + 1)
  } else if (event.key === 'Home') {
    event.preventDefault()
    focusAt(0)
  } else if (event.key === 'End') {
    event.preventDefault()
    focusAt(props.length - 1)
  }
}

function onPaste(index: number, event: ClipboardEvent) {
  event.preventDefault()
  place(index, event.clipboardData?.getData('text') ?? '')
}

function focus() {
  focusAt(Math.min(model.value.length, props.length - 1))
}

onMounted(() => {
  if (props.autofocus) focus()
})

// The boxes start disabled while a code is being sent; focus them once they open up.
watch(() => props.disabled, async (now, before) => {
  if (before && !now && props.autofocus) {
    await nextTick()
    focus()
  }
})

defineExpose({ focus })
</script>

<template>
  <div role="group" :aria-label="label" class="flex justify-center gap-2">
    <input
      v-for="(digit, index) in digits"
      :key="index"
      ref="inputs"
      :value="digit"
      type="text"
      inputmode="numeric"
      pattern="[0-9]*"
      :autocomplete="index === 0 ? 'one-time-code' : 'off'"
      :aria-label="`${label}, digit ${index + 1} of ${length}`"
      :aria-invalid="invalid || undefined"
      :disabled="disabled"
      :maxlength="length"
      class="size-11 rounded-md bg-default text-center font-mono text-lg text-highlighted ring ring-inset outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-75 sm:size-12"
      :class="invalid ? 'ring-error' : 'ring-accented'"
      @input="onInput(index, $event)"
      @keydown="onKeydown(index, $event)"
      @paste="onPaste(index, $event)"
      @focus="($event.target as HTMLInputElement).select()"
    >
  </div>
</template>
