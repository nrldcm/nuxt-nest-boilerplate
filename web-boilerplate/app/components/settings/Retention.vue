<script setup lang="ts">
import type { Settings } from '#shared/types/api'

const props = defineProps<{ settings: Settings, canEdit: boolean }>()
const emit = defineEmits<{ saved: [settings: Settings] }>()

const rpc = useRpc()
const notify = useNotify()

/** The same limits as the API: 3 months at least, 10 years at most, or forever. */
const MIN_DAYS = 90
const MAX_DAYS = 3650

interface Period {
  /** Kept for ever: the number of days is not used. */
  forever: boolean
  days: number
}

const KINDS = [
  {
    key: 'auditTrailDays' as const,
    title: 'Audit trail',
    text: 'The record of who changed what: accounts, roles, access policies, settings and connected apps.',
    fallback: 365
  },
  {
    key: 'auditLogsDays' as const,
    title: 'Audit logs and request logs',
    text: 'Sign-ins and other security events, and every request the system answered.',
    fallback: 90
  }
]

function period(days: number, fallback: number): Period {
  return { forever: days === 0, days: days === 0 ? fallback : days }
}

function build() {
  return {
    auditTrailDays: period(props.settings.retention.auditTrailDays, 365),
    auditLogsDays: period(props.settings.retention.auditLogsDays, 90)
  }
}

const draft = ref(build())
const saving = ref(false)

watch(() => props.settings, () => {
  draft.value = build()
})

const valid = (value: Period) => value.forever || (Number.isInteger(value.days) && value.days >= MIN_DAYS && value.days <= MAX_DAYS)
const daysOf = (value: Period) => value.forever ? 0 : value.days

const changes = computed(() => Object.fromEntries(KINDS
  .filter(kind => daysOf(draft.value[kind.key]) !== props.settings.retention[kind.key])
  .map(kind => [kind.key, daysOf(draft.value[kind.key])])))
const dirty = computed(() => Object.keys(changes.value).length > 0)
const invalid = computed(() => KINDS.some(kind => !valid(draft.value[kind.key])))

function years(days: number): string {
  if (days < 365) return `about ${Math.round(days / 30)} months`
  const value = Math.round((days / 365) * 10) / 10
  return `about ${value} ${value === 1 ? 'year' : 'years'}`
}

async function save() {
  if (saving.value || invalid.value || !dirty.value) return
  saving.value = true
  try {
    const next = await rpc.call('settings.updateRetention', changes.value)
    emit('saved', next)
    notify.success('Data retention saved')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-4 sm:gap-6" @submit.prevent="save">
    <UAlert
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      description="Older entries are deleted automatically, a little at a time. Nothing newer than 3 months (90 days) is ever deleted. Changing this asks you to verify first, and the change is recorded in the audit trail."
    />

    <section v-for="kind in KINDS" :key="kind.key" class="rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6">
      <div class="flex flex-col gap-3 border-b border-default pb-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div class="min-w-0">
          <h3 class="font-semibold text-highlighted">
            {{ kind.title }}
          </h3>
          <p class="mt-1 text-sm text-muted">
            {{ kind.text }}
          </p>
        </div>
        <USwitch
          v-model="draft[kind.key].forever"
          label="Keep forever"
          :aria-label="`Keep ${kind.title.toLowerCase()} forever`"
          class="shrink-0"
          :disabled="!canEdit"
        />
      </div>

      <UFormField
        label="Delete entries older than"
        :description="draft[kind.key].forever ? 'Entries are never deleted.' : `Between ${MIN_DAYS} and ${MAX_DAYS.toLocaleString('en')} days.`"
        :error="!valid(draft[kind.key]) ? `Enter a whole number of days from ${MIN_DAYS} to ${MAX_DAYS.toLocaleString('en')}.` : undefined"
        :ui="{ container: 'mt-3' }"
      >
        <div class="flex flex-wrap items-center gap-2">
          <UInputNumber
            v-model="draft[kind.key].days"
            :min="MIN_DAYS"
            :max="MAX_DAYS"
            :disabled="!canEdit || draft[kind.key].forever"
            :aria-label="`Days to keep ${kind.title.toLowerCase()}`"
            class="w-36"
          />
          <span class="text-sm text-muted">days</span>
          <span v-if="!draft[kind.key].forever && valid(draft[kind.key])" class="text-sm text-dimmed">({{ years(draft[kind.key].days) }})</span>
        </div>
      </UFormField>
    </section>

    <div v-if="canEdit" class="flex gap-2">
      <UButton
        type="submit"
        label="Save retention"
        :loading="saving"
        :disabled="!dirty || invalid"
      />
      <UButton
        label="Discard"
        color="neutral"
        variant="outline"
        :disabled="!dirty || saving"
        @click="draft = build()"
      />
    </div>
  </form>
</template>
