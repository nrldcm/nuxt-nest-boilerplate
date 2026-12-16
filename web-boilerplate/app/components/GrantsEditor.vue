<script setup lang="ts">
import type { Permission } from '#shared/types/api'

const rows = defineModel<GrantRow[]>({ required: true })

const props = defineProps<{
  permissions: Permission[]
  errors?: Record<number, string>
  disabled?: boolean
}>()

const openRows = ref(new Set<string>())

const { can } = usePermissions()
const { catalog } = useRuleCatalog()

/** The system tools are offered only to people who hold them: nobody else can give them out. */
const itemsFor = (current: string) => actionGroups(props.permissions, {
  catalog: catalog.value,
  hide: code => code.startsWith('system:') && !can(code),
  keep: current ? [current] : []
})

const fieldsOf = (row: GrantRow) => row.fieldsText.split(',').map(field => field.trim()).filter(Boolean)
const fieldItems = (row: GrantRow) => [...new Set([...limitableFields(catalog.value, [row.permission]), ...fieldsOf(row)])].map(field => ({ label: humanise(field), value: field }))
const isOpen = (row: GrantRow) => openRows.value.has(row.key) || !!row.conditionText || !!row.fieldsText || !!row.problem

function add() {
  rows.value = [...rows.value, newRow()]
}

function remove(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
}

function toggle(key: string) {
  const next = new Set(openRows.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  openRows.value = next
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div
      v-for="(row, index) in rows"
      :key="row.key"
      class="rounded-lg border border-default p-3 flex flex-col gap-3"
    >
      <div class="flex flex-wrap items-start gap-2">
        <USelectMenu
          v-model="row.permission"
          :items="itemsFor(row.permission)"
          value-key="value"
          :filter-fields="['label', 'value', 'group']"
          placeholder="Choose a permission"
          :aria-label="row.permission ? `Permission ${index + 1}: ${actionLabel(row.permission, permissions, catalog)}` : `Permission ${index + 1}`"
          :ui="{ itemDescription: 'font-mono text-xs' }"
          class="min-w-64 flex-1"
          :disabled="disabled"
        />
        <UButton
          v-if="!row.conditionText && !row.fieldsText && !row.problem"
          :label="openRows.has(row.key) ? 'Close' : 'Add a limit'"
          :icon="openRows.has(row.key) ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          color="neutral"
          variant="outline"
          :aria-expanded="openRows.has(row.key)"
          :disabled="disabled || !row.permission"
          @click="toggle(row.key)"
        />
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          aria-label="Remove grant"
          :disabled="disabled"
          @click="remove(index)"
        />
      </div>

      <code v-if="row.permission" class="font-mono text-xs text-muted">{{ row.permission }}</code>

      <div v-if="row.permission && isOpen(row)" class="flex flex-col gap-3">
        <ConditionBuilder
          v-model="row.conditionText"
          v-model:problem="row.problem"
          :actions="[row.permission]"
          lead="This permission counts"
          always="No condition: this permission always counts."
          :strict="!!errors?.[index]"
          :disabled="disabled"
        />
        <UFormField
          v-if="fieldItems(row).length"
          label="Only these fields"
          description="Leave it empty to allow every field."
        >
          <USelectMenu
            :model-value="fieldsOf(row)"
            :items="fieldItems(row)"
            value-key="value"
            multiple
            placeholder="Every field"
            class="w-full"
            :disabled="disabled"
            @update:model-value="row.fieldsText = $event.join(', ')"
          />
        </UFormField>
      </div>

      <p v-if="errors?.[index]" class="text-sm text-error">
        {{ errors[index] }}
      </p>
    </div>

    <p v-if="rows.length === 0" class="text-sm text-muted">
      No grants. This role cannot do anything yet.
    </p>

    <UButton
      label="Add grant"
      icon="i-lucide-plus"
      color="neutral"
      variant="subtle"
      class="w-fit"
      :disabled="disabled"
      @click="add"
    />
  </div>
</template>
