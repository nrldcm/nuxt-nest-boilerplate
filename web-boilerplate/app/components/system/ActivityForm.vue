<script setup lang="ts">
import { ACTIVITY_TYPE_INFO, ACTIVITY_TYPE_ORDER, IMPACT_LABELS, REMINDER_PRESETS, USUAL_IMPACT, activityProblem, browserTimeZone, buildBody, buildPatch, emptyForm, formFromActivity, formIssues, isPlanProblem, reminderLabel, timeEcho, timeZoneOptions } from '~/utils/system-activities'
import type { ActivityType, ScheduledActivity } from '#shared/types/schedule'
import { ACTIVITY_MAX_AFFECTED, ACTIVITY_MESSAGE_MAX } from '#shared/rpc/system-activities'
import type { ActivityForm, FormIssues } from '~/utils/system-activities'

const props = defineProps<{
  /** The activity being changed; left out when planning a new one. */
  activity?: ScheduledActivity | null
}>()

const emit = defineEmits<{
  saved: [activity: ScheduledActivity]
  stale: []
}>()

const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { availability } = useSystemConsole()
const now = useNow({ interval: 30_000 })

const editing = computed(() => !!props.activity)
const form = ref<ActivityForm>(props.activity ? formFromActivity(props.activity) : emptyForm())
const initial = JSON.stringify(form.value)
const touched = ref(false)
const saving = ref(false)
const saved = ref(false)
const problem = ref('')

const dirty = computed(() => !saved.value && JSON.stringify(form.value) !== initial)
const { open: leaveOpen, leave } = useUnsavedGuard(dirty)

/* ----- what can be planned */

const consoleOn = computed(() => availability.value === 'enabled')
const typeItems = computed(() => ACTIVITY_TYPE_ORDER.map((type) => {
  const info = ACTIVITY_TYPE_INFO[type]
  let blocked: string | null = null
  if (info.needs === 'restart' && !(can('system:restart') && consoleOn.value)) blocked = 'Needs the system console and permission to restart servers.'
  if (info.needs === 'config' && !(can('system:config:write') && consoleOn.value)) blocked = 'Needs the system console and permission to change settings.'
  return {
    label: info.label,
    value: type,
    description: blocked ?? info.help,
    disabled: !!blocked && !(editing.value && props.activity?.type === type)
  }
}))

const info = computed(() => ACTIVITY_TYPE_INFO[form.value.type])
const needsEnd = computed(() => info.value.needsEnd)
const endShown = computed(() => needsEnd.value || form.value.hasEnd)

watch(() => form.value.type, (type: ActivityType) => {
  if (ACTIVITY_TYPE_INFO[type].needsEnd) form.value.hasEnd = true
})

/* ----- the lists to pick from */

const zones = computed(() => timeZoneOptions([form.value.timezone, browserTimeZone()]))
const featureItems = computed(() => Object.keys(FEATURE_CATALOG).map(key => ({ label: featureLabel(key), value: key, description: featureOffText(key) })))
const reminderItems = computed(() => [...new Set([...REMINDER_PRESETS, ...form.value.reminders])]
  .sort((a, b) => b - a)
  .map(minutes => ({ label: reminderLabel(minutes), value: String(minutes) })))
/** The checkboxes work with text; the form keeps minutes. */
const chosenReminders = computed({
  get: () => form.value.reminders.map(String),
  set: (values: string[]) => {
    form.value.reminders = values.map(Number)
  }
})

const roleList = useRpcData('roles.list', {}, { key: 'activity-roles', enabled: () => can('roles:read') })
const roleItems = computed(() => {
  const names = new Set((roleList.data.value ?? []).map(role => role.name))
  for (const name of form.value.roles) names.add(name)
  return [...names].sort().map(name => ({ label: name, value: name }))
})
const rolesAvailable = computed(() => roleItems.value.length > 0)
const audienceItems = computed(() => [
  { label: 'Everyone', value: 'all', description: 'Everyone with an account.' },
  { label: 'Only some roles', value: 'roles', description: rolesAvailable.value ? 'Only people with the roles you choose.' : 'You need permission to see roles to choose this.', disabled: !rolesAvailable.value && form.value.audience !== 'roles' }
])

const impactItems = computed(() => [
  { label: `Usual for this kind: ${IMPACT_LABELS[USUAL_IMPACT[form.value.type]]}`, value: 'usual' },
  ...(Object.keys(IMPACT_LABELS) as (keyof typeof IMPACT_LABELS)[]).map(value => ({ label: IMPACT_LABELS[value], value }))
])
const impact = computed({
  get: () => form.value.impact || 'usual',
  set: (value: string) => {
    form.value.impact = value === 'usual' ? '' : value as ActivityForm['impact']
  }
})

const serviceItems = [{ label: 'API server', value: 'api' }, { label: 'Web server', value: 'web' }]
const modeItems = [
  { label: 'One by one', value: 'rolling', description: 'People hardly notice.' },
  { label: 'All at once', value: 'all', description: 'Everyone is cut off for a moment.' }
]
const restartItems = [
  { label: 'Restart one by one', value: 'rolling' },
  { label: 'Restart all at once', value: 'all' },
  { label: 'Do not restart', value: 'none' }
]

/* ----- checks and preview */

const issues = computed<FormIssues>(() => formIssues(form.value, now.value.getTime(), props.activity ? { originalStartsAt: props.activity.startsAt } : {}))
const shownIssues = computed<FormIssues>(() => touched.value ? issues.value : {})
const body = computed(() => Object.keys(issues.value).length === 0 ? buildBody(form.value) : null)
const waiting = computed(() => `Fill in the details to see the preview. ${Object.values(issues.value)[0] ?? ''}`.trim())
const startEcho = computed(() => timeEcho(form.value.startsAt, form.value.timezone))
const endEcho = computed(() => endShown.value ? timeEcho(form.value.endsAt, form.value.timezone) : null)

/* ----- saving */

async function submit() {
  touched.value = true
  problem.value = ''
  if (saving.value) return
  if (Object.keys(issues.value).length > 0) {
    problem.value = 'Some details need a look. They are marked below.'
    return
  }
  saving.value = true
  try {
    let result: ScheduledActivity
    if (props.activity) {
      const changes = buildPatch(form.value, props.activity)
      if (!changes) {
        problem.value = 'You have not changed anything.'
        return
      }
      result = await rpc.call('system.activityUpdate', { id: props.activity.id, ...changes })
    } else {
      const created = buildBody(form.value)
      if (!created) return
      result = await rpc.call('system.activityCreate', created)
    }
    saved.value = true
    notify.success(editing.value ? 'Saved' : 'Planned', editing.value ? `${result.title} is updated. If the time moved, people are told the new time.` : `${result.title} is planned. People are told at once, then reminded before it starts.`)
    emit('saved', result)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const failure = describeError(error)
    if (isPlanProblem(failure)) {
      problem.value = activityProblem(failure)
      if (failure.status === 409 || failure.status === 404) emit('stale')
    } else {
      notify.error(error, editing.value ? 'Could not save' : 'Could not plan it')
    }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start" novalidate @submit.prevent="submit">
    <div class="flex min-w-0 flex-col gap-6">
      <UAlert
        v-if="problem"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-x"
        :description="problem"
        role="alert"
        data-testid="activity-problem"
      />

      <fieldset class="flex flex-col gap-4 rounded-lg p-4 ring ring-default" :disabled="saving">
        <legend class="px-1 text-sm font-semibold text-highlighted">
          What is happening
        </legend>
        <URadioGroup
          v-model="form.type"
          legend="Kind of activity"
          :items="typeItems"
          :disabled="editing"
          variant="card"
          class="w-full"
          :ui="{ fieldset: 'grid grid-cols-1 gap-2 sm:grid-cols-2' }"
        />
        <p v-if="editing" class="text-xs text-muted">
          The kind cannot be changed. Cancel this one and plan a new one instead.
        </p>

        <UFormField
          label="Name"
          required
          :error="shownIssues.title"
          help="Shown to administrators. For an announcement it is also the headline people read."
        >
          <UInput
            v-model="form.title"
            :maxlength="200"
            class="w-full"
            placeholder="Release 1.2"
          />
        </UFormField>

        <template v-if="form.type === 'restart' || form.type === 'config_change'">
          <UFormField label="Which server">
            <USelect v-model="form.service" :items="serviceItems" class="w-full sm:w-56" />
          </UFormField>
        </template>
        <UFormField v-if="form.type === 'restart'" label="How to restart">
          <URadioGroup v-model="form.mode" :items="modeItems" legend="How to restart" />
        </UFormField>
        <template v-if="form.type === 'config_change'">
          <UFormField
            label="Settings version to apply"
            required
            :error="shownIssues.version"
            help="The number of a saved version, from the History tab. It must be one that was applied before."
          >
            <UInputNumber
              v-model="form.version"
              :min="1"
              :step="1"
              class="w-full sm:w-56"
            />
          </UFormField>
          <UFormField label="After applying it">
            <USelect v-model="form.restart" :items="restartItems" class="w-full sm:w-72" />
          </UFormField>
        </template>
        <UFormField
          v-if="form.type === 'feature_downtime'"
          label="Features to turn off"
          required
          :error="shownIssues.features"
        >
          <UCheckboxGroup v-model="form.features" legend="Features to turn off" :items="featureItems" />
        </UFormField>
      </fieldset>

      <fieldset class="flex flex-col gap-4 rounded-lg p-4 ring ring-default" :disabled="saving">
        <legend class="px-1 text-sm font-semibold text-highlighted">
          When
        </legend>
        <UFormField
          label="Time zone"
          required
          :error="shownIssues.timezone"
          help="The times below are in this time zone. People are shown it in their messages."
        >
          <USelectMenu
            v-model="form.timezone"
            :items="zones"
            class="w-full sm:w-80"
            aria-label="Time zone"
          />
        </UFormField>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <UFormField
            label="Starts"
            required
            :error="shownIssues.startsAt"
            :help="startEcho ?? undefined"
          >
            <UInput v-model="form.startsAt" type="datetime-local" class="w-full" />
          </UFormField>
          <div class="flex flex-col gap-2">
            <USwitch
              v-if="!needsEnd"
              v-model="form.hasEnd"
              label="Has an end time"
              description="Say when it should be over."
            />
            <UFormField
              v-if="endShown"
              label="Ends"
              :required="needsEnd"
              :error="shownIssues.endsAt"
              :help="endEcho ?? undefined"
            >
              <UInput v-model="form.endsAt" type="datetime-local" class="w-full" />
            </UFormField>
          </div>
        </div>
      </fieldset>

      <fieldset class="flex flex-col gap-4 rounded-lg p-4 ring ring-default" :disabled="saving">
        <legend class="px-1 text-sm font-semibold text-highlighted">
          Who is told, and what they read
        </legend>
        <UFormField label="Who is told">
          <URadioGroup v-model="form.audience" legend="Who is told" :items="audienceItems" />
        </UFormField>
        <UFormField
          v-if="form.audience === 'roles'"
          label="Roles"
          required
          :error="shownIssues.roles"
        >
          <UCheckboxGroup v-model="form.roles" legend="Roles" :items="roleItems" />
        </UFormField>
        <UFormField label="What people will notice">
          <USelect v-model="impact" :items="impactItems" class="w-full sm:w-96" />
        </UFormField>
        <UFormField
          label="What is affected"
          :error="shownIssues.affected"
          :help="form.type === 'feature_downtime' ? `Optional. Left empty, the names of the features above are used. Up to ${ACTIVITY_MAX_AFFECTED}.` : `Optional, in plain words, such as “Transfers”. Up to ${ACTIVITY_MAX_AFFECTED}.`"
        >
          <UInputTags v-model="form.affected" :max="ACTIVITY_MAX_AFFECTED" class="w-full" />
        </UFormField>
        <UFormField label="A note for people" :error="shownIssues.message" help="Optional. Added to every message.">
          <UTextarea
            v-model="form.message"
            :rows="2"
            :maxlength="ACTIVITY_MESSAGE_MAX"
            class="w-full"
            placeholder="You can still sign in with your email or Google."
          />
        </UFormField>
      </fieldset>

      <fieldset class="flex flex-col gap-4 rounded-lg p-4 ring ring-default" :disabled="saving">
        <legend class="px-1 text-sm font-semibold text-highlighted">
          How people are told
        </legend>
        <div class="flex flex-col gap-2">
          <UCheckbox
            model-value
            disabled
            label="In the app"
            description="Always on. People see it in their notifications and in the bar at the top."
          />
          <UCheckbox v-model="form.email" label="Email" description="A copy by email." />
          <UCheckbox v-model="form.sms" label="Text message" description="A short copy by text message." />
        </div>
        <UFormField label="Reminders" :error="shownIssues.reminders" help="Sent before it starts. A reminder that is already late is not sent.">
          <UCheckboxGroup v-model="chosenReminders" legend="Reminders" :items="reminderItems" />
        </UFormField>
      </fieldset>

      <div class="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p class="text-xs text-muted">
          You may be asked to verify it is you.
        </p>
        <div class="flex justify-end gap-2">
          <UButton
            label="Back"
            color="neutral"
            variant="outline"
            to="/system/activities"
            :disabled="saving"
          />
          <UButton
            type="submit"
            :label="editing ? 'Save changes' : 'Plan it'"
            icon="i-lucide-calendar-check"
            :loading="saving"
          />
        </div>
      </div>
    </div>

    <aside class="min-w-0 lg:sticky lg:top-4">
      <SystemActivityPreview :body="body" :waiting="waiting" :timezone="form.timezone" />
    </aside>

    <SystemLeaveModal v-model:open="leaveOpen" what="plan" @leave="leave" />
  </form>
</template>
