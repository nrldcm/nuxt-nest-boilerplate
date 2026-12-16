<script setup lang="ts">
/** The input for one value of a rule. Which one it is follows from the type the API gives, never from a name. */
const props = defineProps<{
  attribute: RuleAttribute
  choice: string
  modelValue: RuleValue
  references: RuleAttribute[]
  /** Role names, or null when this account may not read them. */
  roles: string[] | null
  /** Read out before the value, so that every input has its own name. */
  name: string
  disabled?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: RuleValue] }>()

const kind = computed(() => valueKind(props.attribute, props.choice))
const list = computed(() => Array.isArray(props.modelValue) ? props.modelValue : [])
const one = computed(() => Array.isArray(props.modelValue) ? undefined : props.modelValue)

const hourText = (hour: number) => {
  if (hour === 0) return '00:00 (midnight)'
  if (hour === 12) return '12:00 (noon)'
  if (hour === 24) return '24:00 (end of the day)'
  return `${formatHour(hour)} (${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'})`
}
const hourItems = (from: number, to: number, current: unknown) => {
  const hours = Array.from({ length: to - from + 1 }, (_, index) => from + index)
  if (typeof current === 'number' && !hours.includes(current)) hours.push(current)
  return hours.map(value => ({ label: hourText(value), value }))
}

const options = computed(() => {
  const known = props.attribute.enum ?? props.roles
  if (!known) return null
  const chosen = (Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue]).filter(item => typeof item === 'string')
  // Role names stay as they are written; fixed options such as "active" read better with a capital.
  const label = (value: string) => props.attribute.enum && value === value.toLowerCase() ? humanise(value) : value
  return [...new Set([...known, ...chosen])].map(value => ({ label: label(value), value }))
})

const referenceItems = computed(() => props.references.map(item => ({ label: item.scope === 'env' ? `The ${lowerFirst(item.label)}` : item.label, value: item.path })))

function setHour(index: number, hour: number) {
  const next = [...list.value]
  next[index] = hour
  emit('update:modelValue', next)
}

function toggleDay(day: number) {
  const chosen = list.value.includes(day) ? list.value.filter(item => item !== day) : [...list.value, day]
  emit('update:modelValue', WEEK_ORDER.filter(item => chosen.includes(item)))
}

const setNumbers = (values: string[]) => emit('update:modelValue', values.map(value => value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value))
</script>

<template>
  <USelect
    v-if="kind === 'ref'"
    :model-value="(one as string | undefined)"
    :items="referenceItems"
    :aria-label="name"
    :disabled="disabled"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event)"
  />

  <USelect
    v-else-if="kind === 'boolean'"
    :model-value="one === undefined ? undefined : String(one)"
    :items="[{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }]"
    :aria-label="name"
    :disabled="disabled"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event === 'true')"
  />

  <USelect
    v-else-if="kind === 'hour'"
    :model-value="(one as number | undefined)"
    :items="hourItems(0, 23, one)"
    :aria-label="name"
    :disabled="disabled"
    placeholder="Choose a time"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event)"
  />

  <div v-else-if="kind === 'hours'" class="flex flex-wrap items-center gap-2">
    <USelect
      :model-value="(list[0] as number | undefined)"
      :items="hourItems(0, 23, list[0])"
      :aria-label="`${name}, from`"
      :disabled="disabled"
      class="min-w-36 flex-1"
      @update:model-value="setHour(0, $event)"
    />
    <span class="text-sm text-muted">and</span>
    <USelect
      :model-value="(list[1] as number | undefined)"
      :items="hourItems(1, 24, list[1])"
      :aria-label="`${name}, until`"
      :disabled="disabled"
      class="min-w-36 flex-1"
      @update:model-value="setHour(1, $event)"
    />
  </div>

  <USelect
    v-else-if="kind === 'weekday'"
    :model-value="(one as number | undefined)"
    :items="WEEK_ORDER.map(day => ({ label: WEEKDAYS[day], value: day }))"
    :aria-label="name"
    :disabled="disabled"
    placeholder="Choose a day"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event)"
  />

  <div
    v-else-if="kind === 'weekdays'"
    role="group"
    :aria-label="name"
    class="flex flex-wrap gap-1.5"
  >
    <UButton
      v-for="day in WEEK_ORDER"
      :key="day"
      size="sm"
      :color="list.includes(day) ? 'primary' : 'neutral'"
      :variant="list.includes(day) ? 'solid' : 'outline'"
      :aria-pressed="list.includes(day)"
      :aria-label="WEEKDAYS[day]"
      :disabled="disabled"
      class="min-w-12 justify-center"
      @click="toggleDay(day)"
    >
      {{ WEEKDAYS[day]?.slice(0, 3) }}
    </UButton>
  </div>

  <UInputNumber
    v-else-if="kind === 'number'"
    :model-value="(one as number | undefined)"
    :aria-label="name"
    :disabled="disabled"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event ?? undefined)"
  />

  <UInputTags
    v-else-if="kind === 'numbers'"
    :model-value="list.map(String)"
    :aria-label="name"
    :disabled="disabled"
    add-on-blur
    placeholder="Type a number and press Enter"
    class="w-full"
    @update:model-value="setNumbers($event as string[])"
  />

  <USelectMenu
    v-else-if="kind === 'options' && options"
    :model-value="(list as string[])"
    :items="options"
    value-key="value"
    multiple
    :aria-label="list.length ? `${name}: ${list.join(', ')}` : name"
    :disabled="disabled"
    placeholder="Choose one or more"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event)"
  />

  <USelectMenu
    v-else-if="kind === 'option' && options"
    :model-value="(one as string | undefined)"
    :items="options"
    value-key="value"
    :aria-label="one ? `${name}: ${one}` : name"
    :disabled="disabled"
    placeholder="Choose one"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event)"
  />

  <UInputTags
    v-else-if="kind === 'texts' || kind === 'options' || kind === 'ranges'"
    :model-value="(list as string[])"
    :aria-label="name"
    :disabled="disabled"
    add-on-blur
    :placeholder="kind === 'ranges' ? '203.0.113.7 or 10.0.0.0/8, then Enter' : 'Type a value and press Enter'"
    class="w-full"
    @update:model-value="emit('update:modelValue', $event as string[])"
  />

  <UInput
    v-else-if="kind !== 'none'"
    :model-value="(one as string | undefined)"
    :aria-label="name"
    :disabled="disabled"
    :maxlength="256"
    autocomplete="off"
    placeholder="Type a value"
    class="w-full"
    @update:model-value="emit('update:modelValue', String($event ?? ''))"
  />
</template>
