<script setup lang="ts">
/**
 * A condition made by choosing, with the text version one click away. The model is the same JSON text that
 * ConditionEditor uses, so a form can use either. `problem` is set while something is still missing; the text then
 * keeps the last complete condition, and the form must not be saved.
 */
const text = defineModel<string>({ default: '' })
const problem = defineModel<string | undefined>('problem')

const props = withDefaults(defineProps<{
  /** Permission codes the condition is about; they decide which details of the record exist. */
  actions: readonly string[]
  /** Starts the sentence, for example "Block these actions". */
  lead: string
  /** Shown when there is no condition. */
  always: string
  error?: string
  /** Show what is missing as an error, after a first try to save. */
  strict?: boolean
  disabled?: boolean
}>(), { error: undefined })

const { can } = usePermissions()
const { catalog, loading } = useRuleCatalog()
const roleList = useRpcData('roles.list', {}, { key: 'rule-roles', enabled: () => can('roles:read') })
const roles = computed(() => roleList.data.value ? roleList.data.value.map(role => role.name) : null)

const context = computed<RuleContext | null>(() => catalog.value ? { catalog: catalog.value, actions: props.actions.filter(Boolean) } : null)
const model = ref<RuleModel>(emptyRule())
const asText = ref(false)
/** The text holds a condition this form cannot show without changing it. */
const tooDetailed = ref(false)
const simple = computed(() => !!context.value && !asText.value && !tooDetailed.value)

function read(): boolean {
  const syntax = parseJsonObject(text.value)
  const parsed = context.value && syntax.ok ? parseCondition(context.value, syntax.value) : null
  if (parsed) model.value = parsed
  return parsed !== null
}

const textOf = (condition: unknown) => condition === null ? '' : prettyJson(condition)
let written: string | undefined

function write() {
  if (!context.value || !simple.value) {
    problem.value = undefined
    return
  }
  // Not read back from `problem`: the form that holds it gives the new value only after its next update.
  const missing = ruleProblem(context.value, model.value)
  problem.value = missing ?? undefined
  if (missing || props.disabled) return
  const condition = buildCondition(context.value, model.value)
  const current = parseJsonObject(text.value)
  // Opening a rule must not touch it: the text changes only when the condition does.
  if (current.ok && sameCondition(current.value, condition)) return
  written = textOf(condition)
  text.value = written
}

watch([text, () => !!context.value], () => {
  if (!context.value || (text.value === written && !tooDetailed.value)) return
  if (asText.value) return
  tooDetailed.value = !read()
}, { immediate: true })
watch([model, context, simple], write, { deep: true, immediate: true })

const canSwitch = computed(() => {
  const syntax = parseJsonObject(text.value)
  return !!context.value && syntax.ok && parseCondition(context.value, syntax.value) !== null
})

function showText() {
  asText.value = true
}

function showSimple() {
  if (!read()) return
  tooDetailed.value = false
  asText.value = false
}

// --- The form -------------------------------------------------------------------------------------------------------

const groups = computed<ActionItem[][]>(() => {
  if (!context.value) return []
  const found = attributesFor(context.value)
  const sections: [string, RuleAttribute[]][] = [['The person', found.subject], ['The record', found.resource], ['Time and place', found.env]]
  return sections.filter(([, list]) => list.length).map(([label, list]) => [
    { label, type: 'label' as const },
    ...list.map(attribute => ({ label: attribute.label, value: attribute.path, description: attribute.hint, group: label }))
  ])
})

/** The choices, with the one in use added when it is not offered any more (or never was). */
function itemsFor(row: RuleRow): ActionItem[][] {
  const attribute = context.value && row.attr ? attributeAt(context.value, row.attr) : undefined
  if (!attribute || groups.value.flat().some(item => item.value === row.attr)) return groups.value
  return [[{ label: attribute.label, value: attribute.path, description: attribute.hint }], ...groups.value]
}

const joinItems = computed(() => model.value.rows.length > 1
  ? [
      { label: 'when all of these are true', value: 'when:all' },
      { label: 'when any of these is true', value: 'when:any' },
      { label: 'unless all of these are true', value: 'unless:all' },
      { label: 'unless any of these is true', value: 'unless:any' }
    ]
  : [{ label: 'when this is true', value: 'when:all' }, { label: 'unless this is true', value: 'unless:all' }])

const join = computed({
  get: () => `${model.value.unless ? 'unless' : 'when'}:${model.value.rows.length > 1 ? model.value.match : 'all'}`,
  set: (value: string) => {
    const [mode, match] = value.split(':') as ['when' | 'unless', 'all' | 'any']
    model.value = { ...model.value, unless: mode === 'unless', match }
  }
})

const views = computed(() => {
  const ctx = context.value
  if (!ctx) return []
  return model.value.rows.map((row, index) => {
    const attribute = attributeAt(ctx, row.attr)
    return {
      row,
      index,
      attribute,
      items: itemsFor(row),
      choices: choicesFor(ctx, attribute, row.choice),
      references: attribute ? referencesFor(ctx, attribute, row.choice, row.value) : [],
      hasValue: valueKind(attribute, row.choice) !== 'none',
      problem: rowProblem(ctx, row),
      // Not a matter of finishing the form: it says so at once.
      unavailable: !!row.attr && !attribute?.available
    }
  })
})

function update(index: number, row: RuleRow) {
  model.value = { ...model.value, rows: model.value.rows.map((item, i) => i === index ? row : item) }
}

function add() {
  model.value = { ...model.value, rows: [...model.value.rows, newRuleRow()] }
}

function remove(index: number) {
  const rows = model.value.rows.filter((_, i) => i !== index)
  model.value = rows.length ? { ...model.value, rows } : emptyRule()
}

const usesLocalTime = computed(() => views.value.some(view => usesLocalClock(view.attribute)))
</script>

<template>
  <div class="flex flex-col gap-3 w-full" data-testid="condition-builder">
    <div v-if="loading" class="flex flex-col gap-2" aria-hidden="true">
      <USkeleton class="h-8 w-full" />
      <USkeleton class="h-8 w-2/3" />
    </div>

    <template v-else-if="simple">
      <p v-if="views.length === 0" class="text-sm text-muted">
        {{ always }}
      </p>

      <template v-else>
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <span class="text-highlighted">{{ lead }}</span>
          <USelect
            v-model="join"
            :items="joinItems"
            aria-label="When the condition counts"
            class="min-w-60 grow sm:grow-0"
            :disabled="disabled"
          />
        </div>

        <ul class="flex flex-col gap-2">
          <li
            v-for="view in views"
            :key="view.row.key"
            class="flex flex-col gap-2"
            data-testid="condition-row"
          >
            <span v-if="view.index > 0" class="text-xs font-medium uppercase text-muted ps-3">{{ model.match === 'all' ? 'and' : 'or' }}</span>
            <div class="flex items-start gap-2 rounded-lg border border-default bg-default p-3">
              <div class="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                <USelectMenu
                  :model-value="view.row.attr || undefined"
                  :items="view.items"
                  value-key="value"
                  :filter-fields="['label', 'description', 'group']"
                  placeholder="What to check"
                  :aria-label="view.attribute ? `Condition ${view.index + 1}, what to check: ${detailTitle(view.attribute)}` : `Condition ${view.index + 1}, what to check`"
                  class="w-full"
                  :disabled="disabled"
                  @update:model-value="update(view.index, withAttribute(context!, view.row, String($event)))"
                >
                  <span v-if="view.attribute" class="truncate">{{ detailTitle(view.attribute) }}</span>
                </USelectMenu>
                <USelect
                  v-if="view.attribute"
                  :model-value="view.row.choice"
                  :items="view.choices"
                  :aria-label="`Condition ${view.index + 1}, comparison`"
                  class="w-full"
                  :disabled="disabled"
                  @update:model-value="update(view.index, withChoice(context!, view.row, $event))"
                />
                <div v-if="view.attribute && view.hasValue" class="sm:col-span-2">
                  <RuleValueInput
                    :attribute="view.attribute"
                    :choice="view.row.choice"
                    :model-value="view.row.value"
                    :references="view.references"
                    :roles="roles"
                    :name="`Condition ${view.index + 1}, value`"
                    :disabled="disabled"
                    @update:model-value="update(view.index, { ...view.row, value: $event })"
                  />
                </div>
                <p
                  v-if="view.problem && !disabled"
                  class="sm:col-span-2 text-xs"
                  :class="strict || view.unavailable ? 'text-error' : 'text-muted'"
                  :role="strict || view.unavailable ? 'alert' : undefined"
                >
                  {{ view.problem }}
                </p>
              </div>
              <UButton
                v-if="!disabled"
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                :aria-label="`Remove condition ${view.index + 1}`"
                @click="remove(view.index)"
              />
            </div>
          </li>
        </ul>

        <p v-if="usesLocalTime" class="text-xs text-muted">
          Days and times follow the clock in {{ catalog!.timeZone }}.
        </p>
      </template>

      <p v-if="error" class="text-sm text-error" role="alert">
        {{ error }}
      </p>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <UButton
          v-if="!disabled"
          label="Add a condition"
          icon="i-lucide-plus"
          color="neutral"
          variant="subtle"
          size="sm"
          @click="add"
        />
        <UButton
          label="Advanced: show as text"
          color="neutral"
          variant="link"
          size="xs"
          class="px-0"
          @click="showText"
        />
      </div>
    </template>

    <template v-else>
      <UAlert
        v-if="tooDetailed && !canSwitch"
        color="info"
        variant="subtle"
        icon="i-lucide-info"
        title="This condition has more detail than the simple form can show"
        description="It is kept exactly as it is. Change it as text below, or remove the text to use the simple form."
        data-testid="condition-too-detailed"
      />
      <ConditionEditor v-model="text" :error="error" :disabled="disabled" />
      <div class="flex flex-wrap items-center justify-between gap-2">
        <AttributeReference />
        <UButton
          v-if="context"
          label="Use the simple form"
          color="neutral"
          variant="link"
          size="xs"
          class="px-0"
          :disabled="!canSwitch"
          @click="showSimple"
        />
      </div>
    </template>
  </div>
</template>
