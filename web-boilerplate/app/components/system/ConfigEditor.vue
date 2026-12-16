<script setup lang="ts">
import type { ConfigItem } from '#shared/types/system-console'

const props = defineProps<{
  item: ConfigItem
  /** The value being typed. For a secret it comes from the page's draft, so the page can wipe it. */
  modelValue: string
  invalid?: boolean
  describedBy?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const label = computed(() => props.item.type === 'secret' ? `New value for ${props.item.key}` : `Value of ${props.item.key}`)
const limits = computed(() => numberLimits(props.item))

const asNumber = computed<number | null | undefined>({
  get: () => /^-?\d+$/.test(props.modelValue.trim()) ? Number(props.modelValue) : undefined,
  set: (value) => {
    emit('update:modelValue', value === undefined || value === null || Number.isNaN(value) ? '' : String(value))
  }
})

const asList = computed<string[]>({
  get: () => splitList(props.modelValue),
  set: (value) => {
    emit('update:modelValue', joinList(value))
  }
})

const asSwitch = computed({
  get: () => props.modelValue === 'true',
  set: (value: boolean) => {
    emit('update:modelValue', value ? 'true' : 'false')
  }
})

function update(value: unknown) {
  emit('update:modelValue', typeof value === 'string' || typeof value === 'number' ? String(value) : '')
}
</script>

<template>
  <div class="w-full max-w-xl">
    <USwitch
      v-if="item.type === 'bool'"
      v-model="asSwitch"
      :label="asSwitch ? 'On' : 'Off'"
      :aria-label="label"
      :aria-describedby="describedBy"
    />

    <UInputNumber
      v-else-if="item.type === 'int'"
      v-model="asNumber"
      :min="limits.min"
      :max="limits.max"
      :step="1"
      :format-options="{ useGrouping: false, maximumFractionDigits: 0 }"
      :aria-label="label"
      :aria-invalid="invalid || undefined"
      :aria-describedby="describedBy"
      class="w-full"
    />

    <USelect
      v-else-if="item.type === 'enum'"
      :model-value="modelValue"
      :items="item.values ?? []"
      :aria-label="label"
      :aria-describedby="describedBy"
      class="w-full"
      @update:model-value="update"
    />

    <UInputTags
      v-else-if="item.type === 'list'"
      v-model="asList"
      :aria-label="label"
      :aria-describedby="describedBy"
      placeholder="Type a value and press Enter"
      class="w-full"
    />

    <!-- A secret: empty, hidden, and marked so browsers and password managers neither fill nor offer to save it. -->
    <PasswordInput
      v-else-if="item.type === 'secret'"
      :model-value="modelValue"
      autocomplete="new-password"
      autocapitalize="off"
      autocorrect="off"
      spellcheck="false"
      data-1p-ignore="true"
      data-lpignore="true"
      data-bwignore="true"
      data-form-type="other"
      placeholder="Enter the new secret"
      :aria-label="label"
      :aria-invalid="invalid || undefined"
      :aria-describedby="describedBy"
      class="w-full"
      @update:model-value="update"
    />

    <UInput
      v-else
      :model-value="modelValue"
      :type="item.type === 'url' ? 'url' : 'text'"
      :placeholder="item.type === 'url' ? 'https://example.com' : undefined"
      autocomplete="off"
      spellcheck="false"
      :aria-label="label"
      :aria-invalid="invalid || undefined"
      :aria-describedby="describedBy"
      class="w-full"
      @update:model-value="update"
    />
  </div>
</template>
