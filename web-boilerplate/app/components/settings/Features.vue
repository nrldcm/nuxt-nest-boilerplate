<script setup lang="ts">
import type { Settings } from '#shared/types/api'

const props = defineProps<{ settings: Settings, canEdit: boolean }>()
const emit = defineEmits<{ saved: [settings: Settings] }>()

const rpc = useRpc()
const notify = useNotify()

function build(): Record<string, FeatureDraft> {
  const draft: Record<string, FeatureDraft> = {}
  for (const key of props.settings.featureKeys) {
    const entry = props.settings.features[key]
    let enabled = entry?.enabled ?? true
    if (key === 'auth.signup') enabled = enabled && props.settings.signup.enabled
    draft[key] = { enabled, message: entry?.message ?? '', until: toLocalInput(entry?.until) }
  }
  return draft
}

const draft = ref(build())
const saving = ref(false)
const confirmOpen = ref(false)

watch(() => props.settings, () => {
  draft.value = build()
})

const baseline = computed(() => {
  const current = { ...props.settings.features }
  if (!current['auth.signup'] && !props.settings.signup.enabled) current['auth.signup'] = { enabled: false }
  else if (current['auth.signup'] && !props.settings.signup.enabled) current['auth.signup'] = { ...current['auth.signup'], enabled: false }
  return current
})

const changes = computed(() => featureUpdates(draft.value, baseline.value))
const turningOff = computed(() => Object.entries(changes.value).filter(([key, value]) => !value.enabled && (baseline.value[key]?.enabled ?? true)).map(([key]) => key))
const dirty = computed(() => Object.keys(changes.value).length > 0)

const sections = computed(() => {
  const known = new Set(Object.keys(FEATURE_CATALOG))
  return FEATURE_GROUPS.map(group => ({
    ...group,
    keys: props.settings.featureKeys.filter(key => group.id === 'other' ? !known.has(key) : FEATURE_CATALOG[key]?.group === group.id)
  })).filter(group => group.keys.length > 0)
})

function requestSave() {
  if (turningOff.value.length > 0) confirmOpen.value = true
  else void save()
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const body: { features: typeof changes.value, signup?: { enabled: boolean } } = { features: changes.value }
    if (changes.value['auth.signup']?.enabled) body.signup = { enabled: true }
    const next = await rpc.call('settings.update', body)
    confirmOpen.value = false
    emit('saved', next)
    notify.success('Feature switches saved', 'Changes apply within about 10 seconds.')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-6" @submit.prevent="requestSave">
    <UAlert
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      description="Switch a feature off to stop people using it while you fix a problem. Nothing is deleted, and switching it back on restores it."
    />

    <section v-for="section in sections" :key="section.id" class="flex flex-col gap-2">
      <h3 class="text-sm font-semibold text-highlighted">
        {{ section.title }}
      </h3>
      <ul class="flex flex-col divide-y divide-default rounded-lg ring ring-default">
        <li v-for="key in section.keys" :key="key" class="flex flex-col gap-3 p-3">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <p class="text-sm font-medium text-highlighted">
                {{ featureLabel(key) }}
              </p>
              <p class="text-xs text-muted">
                When off: {{ featureOffText(key) }}
              </p>
            </div>
            <USwitch
              v-model="draft[key]!.enabled"
              :aria-label="`${featureLabel(key)} is ${draft[key]!.enabled ? 'on' : 'off'}`"
              :disabled="!canEdit"
              :label="draft[key]!.enabled ? 'On' : 'Off'"
            />
          </div>
          <div v-if="!draft[key]!.enabled" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UFormField label="Message people see" hint="Optional">
              <UInput
                v-model="draft[key]!.message"
                :maxlength="300"
                placeholder="Temporarily unavailable. Please use email instead."
                class="w-full"
                :disabled="!canEdit"
              />
            </UFormField>
            <UFormField label="Expected back" hint="Optional" help="Only shown to people. It never turns the feature back on by itself.">
              <UInput
                v-model="draft[key]!.until"
                type="datetime-local"
                class="w-full"
                :disabled="!canEdit"
              />
            </UFormField>
          </div>
        </li>
      </ul>
    </section>

    <div v-if="canEdit" class="flex gap-2">
      <UButton
        type="submit"
        label="Save changes"
        :loading="saving"
        :disabled="!dirty"
      />
      <UButton
        label="Discard"
        color="neutral"
        variant="outline"
        :disabled="!dirty || saving"
        @click="draft = build()"
      />
    </div>

    <ConfirmModal
      v-model:open="confirmOpen"
      title="Switch features off?"
      confirm-label="Switch off"
      color="warning"
      :loading="saving"
      @confirm="save"
    >
      <div class="flex flex-col gap-2 text-sm">
        <p class="text-muted">
          People will notice right away:
        </p>
        <ul class="list-disc pl-5">
          <li v-for="key in turningOff" :key="key">
            <span class="font-medium">{{ featureLabel(key) }}</span>: {{ featureOffText(key) }}
          </li>
        </ul>
      </div>
    </ConfirmModal>
  </form>
</template>
