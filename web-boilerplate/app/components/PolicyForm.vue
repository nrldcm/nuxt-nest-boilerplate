<script setup lang="ts">
import type { Policy } from '#shared/types/api'

const props = defineProps<{
  policy?: Policy
  readonly?: boolean
}>()

const emit = defineEmits<{
  saved: [policy: Policy]
  conflict: []
}>()

const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { fieldErrors, formError, apply, reset } = useFormErrors()
const { catalog } = useRuleCatalog()

const canPermissions = can('permissions:read')
const { data: permissions, loading: permissionsLoading } = await useRpcData('permissions.list', {}, { enabled: canPermissions })

const form = reactive({
  name: '',
  description: '',
  effect: 'deny' as 'allow' | 'deny',
  actions: [] as string[],
  actionsText: '',
  fields: [] as string[],
  enabled: true,
  conditionText: ''
})
const saving = ref(false)
const conditionProblem = ref<string>()
const tried = ref(false)
/** A new key starts the condition form again, also when the text did not change. */
const builderKey = ref(0)

function hydrate() {
  const policy = props.policy
  form.name = policy?.name ?? ''
  form.description = policy?.description ?? ''
  form.effect = policy?.effect ?? 'deny'
  form.actions = [...(policy?.actions ?? [])]
  form.actionsText = (policy?.actions ?? []).join(', ')
  form.fields = [...(policy?.fields ?? [])]
  form.enabled = policy?.enabled ?? true
  form.conditionText = policy?.condition ? prettyJson(policy.condition) : ''
  conditionProblem.value = undefined
  tried.value = false
  builderKey.value += 1
  reset()
}

watch(() => props.policy, hydrate, { immediate: true })

const effects = [
  { label: 'Block', value: 'deny', description: 'Nobody can do it, not even a super admin. A block always wins.' },
  { label: 'Allow', value: 'allow', description: 'Everyone who matches can do it, whatever their role.' }
]

const actions = computed(() => canPermissions ? form.actions : form.actionsText.split(',').map(a => a.trim()).filter(Boolean))
const labelOf = (code: string) => actionLabel(code, permissions.value ?? [], catalog.value)
const actionItems = computed(() => actionGroups(permissions.value ?? [], {
  catalog: catalog.value,
  hide: form.effect === 'deny' ? coversPolicies : code => code.startsWith('system:') && !can(code),
  keep: form.actions
}))

const fieldItems = computed(() => [...new Set([...limitableFields(catalog.value, actions.value), ...form.fields])].map(field => ({ label: humanise(field), value: field })))
watch(actions, (value) => {
  // Fields belong to the actions they were chosen for.
  if (catalog.value) form.fields = form.fields.filter(field => limitableFields(catalog.value, value).includes(field))
})

const context = computed<RuleContext | null>(() => catalog.value ? { catalog: catalog.value, actions: actions.value } : null)
const points = computed(() => !props.policy && form.effect === 'deny' && context.value && actions.value.length ? startingPoints(context.value) : [])

function start(point: StartingPoint) {
  // A name the person typed stays; one that came from another starting point is replaced.
  if (!form.name.trim() || startingPoints(context.value!).some(item => item.title === form.name)) form.name = point.title
  form.conditionText = prettyJson(point.condition)
  conditionProblem.value = undefined
  builderKey.value += 1
}

const savedName = computed(() => policyName(form.name))
const syntax = computed(() => parseJsonObject(form.conditionText))

const summary = computed(() => {
  if (!context.value || !syntax.value.ok || conditionProblem.value) return ''
  return describePolicy({
    effect: form.effect,
    actions: actions.value,
    fields: form.fields,
    permissions: permissions.value ?? [],
    context: context.value,
    condition: parseCondition(context.value, syntax.value.value)
  })
})
const opensToEveryone = computed(() => form.effect === 'allow' && actions.value.length > 0 && !form.conditionText.trim() && !conditionProblem.value)

async function submit() {
  if (saving.value) return
  reset()
  tried.value = true
  const problems: Record<string, string> = {}
  if (!props.policy && savedName.value.length < 2) problems.name = 'Give the rule a name of at least 2 letters.'
  if (actions.value.length === 0) problems.actions = 'Choose at least one action.'
  if (!syntax.value.ok) problems.condition = `This is not a valid condition: ${syntax.value.error}`
  fieldErrors.value = problems
  if (Object.keys(problems).length || conditionProblem.value || !syntax.value.ok) return

  saving.value = true
  try {
    const body = {
      description: form.description.trim() || null,
      effect: form.effect,
      actions: actions.value,
      condition: syntax.value.value,
      fields: form.effect === 'allow' && form.fields.length ? form.fields : null,
      enabled: form.enabled
    }
    const saved = props.policy
      ? await rpc.call('policies.update', { id: props.policy.id, ...body })
      : await rpc.call('policies.create', { name: savedName.value, ...body })
    notify.success(props.policy ? 'Policy updated' : 'Policy created', saved.name)
    emit('saved', saved)
  } catch (error) {
    if (isConflict(error) && props.policy) {
      emit('conflict')
      return
    }
    const info = describeError(error)
    apply(info)
    if (Object.keys(info.fieldErrors).length === 0) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-6" novalidate @submit.prevent="submit">
    <UAlert
      v-if="formError"
      color="error"
      variant="subtle"
      :description="formError"
    />

    <URadioGroup
      v-model="form.effect"
      legend="What should the rule do?"
      :items="effects"
      variant="card"
      :disabled="readonly"
      :ui="{ legend: 'text-sm font-medium text-highlighted', fieldset: 'grid grid-cols-1 gap-2 sm:grid-cols-2', item: 'h-full' }"
    />

    <UFormField
      label="Which actions?"
      required
      :error="fieldErrors.actions"
      :description="form.effect === 'deny' && !readonly ? 'Managing access policies cannot be blocked, so that nobody locks everyone out.' : undefined"
    >
      <ActionPicker
        v-if="canPermissions"
        v-model="form.actions"
        :items="actionItems"
        :label-of="labelOf"
        :loading="permissionsLoading"
        :disabled="readonly"
      />
      <UInput
        v-else
        v-model="form.actionsText"
        class="w-full"
        placeholder="users:delete, roles:*"
        :disabled="readonly"
      />
    </UFormField>

    <UFormField
      v-if="form.effect === 'allow' && fieldItems.length"
      label="Only these fields"
      :error="fieldErrors.fields"
      description="Leave it empty to allow every field."
    >
      <USelectMenu
        v-model="form.fields"
        :items="fieldItems"
        value-key="value"
        multiple
        placeholder="Every field"
        class="w-full"
        :disabled="readonly"
      />
    </UFormField>

    <fieldset class="flex flex-col gap-3 min-w-0">
      <legend class="text-sm font-medium text-highlighted mb-2">
        When?
      </legend>

      <div v-if="points.length" class="flex flex-col gap-2">
        <p class="text-sm text-muted">
          Start with a ready-made rule and change what you need, or add your own conditions.
        </p>
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            v-for="point in points"
            :key="point.id"
            type="button"
            class="flex items-start gap-3 rounded-lg border border-default p-3 text-start transition-colors hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            :data-testid="`start-${point.id}`"
            @click="start(point)"
          >
            <UIcon :name="point.icon" class="size-5 shrink-0 text-primary" />
            <span class="min-w-0">
              <span class="block text-sm font-medium text-highlighted">{{ point.title }}</span>
              <span class="block text-xs text-muted">{{ point.text }}</span>
            </span>
          </button>
        </div>
      </div>

      <ConditionBuilder
        :key="builderKey"
        v-model="form.conditionText"
        v-model:problem="conditionProblem"
        :actions="actions"
        :lead="form.effect === 'deny' ? 'Block' : 'Allow'"
        :always="form.effect === 'deny' ? 'No condition: the actions are always blocked.' : 'No condition: the actions are always allowed.'"
        :error="fieldErrors.condition"
        :strict="tried"
        :disabled="readonly"
      />
    </fieldset>

    <UFormField
      label="Name"
      :required="!policy"
      :error="fieldErrors.name"
      :help="!policy && savedName && savedName !== form.name ? `Saved as ${savedName}` : undefined"
    >
      <UInput
        v-model="form.name"
        class="w-full"
        :maxlength="100"
        :disabled="!!policy || readonly"
        autocomplete="off"
        placeholder="Only during office hours"
      />
    </UFormField>

    <UFormField label="Description" hint="Optional" :error="fieldErrors.description">
      <UInput
        v-model="form.description"
        class="w-full"
        :maxlength="500"
        placeholder="Why this rule exists"
        :disabled="readonly"
      />
    </UFormField>

    <USwitch
      v-model="form.enabled"
      label="Turned on"
      description="A rule that is turned off is kept, but does nothing."
      :disabled="readonly"
    />

    <div
      v-if="summary || conditionProblem"
      class="rounded-lg bg-elevated p-4"
      aria-live="polite"
      data-testid="policy-summary"
    >
      <p class="text-xs font-medium text-muted mb-1">
        In plain words
      </p>
      <p class="text-sm text-highlighted">
        {{ conditionProblem ? 'Finish the condition above to see what the rule does.' : summary }}
      </p>
    </div>

    <UAlert
      v-if="opensToEveryone && !readonly"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      title="This opens the actions to everyone"
      description="Without a condition, every person who signs in can do this. To give it to some people only, use a role, or add a condition."
    />

    <div v-if="!readonly" class="flex gap-2">
      <UButton
        type="submit"
        :label="policy ? 'Save policy' : 'Create policy'"
        :loading="saving"
      />
      <UButton
        v-if="policy"
        label="Discard"
        color="neutral"
        variant="outline"
        @click="hydrate"
      />
    </div>
  </form>
</template>
