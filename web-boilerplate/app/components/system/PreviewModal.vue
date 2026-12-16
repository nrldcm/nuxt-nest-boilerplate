<script setup lang="ts">
import type { ConfigDiff, ConfigVersion } from '#shared/types/system-console'

const props = defineProps<{
  version: ConfigVersion | null
  /** `compare` only shows what restoring would change; `restore` also asks for a reason and restores. */
  mode: 'compare' | 'restore'
}>()

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  restored: [version: ConfigVersion]
  restore: []
}>()

const rpc = useRpc()
const notify = useNotify()

const diff = ref<ConfigDiff | null>(null)
const loading = ref(false)
const failure = ref<unknown>(null)
const reason = ref('')
const touched = ref(false)
const saving = ref(false)
const problem = ref('')

const reasonError = computed(() => touched.value ? reasonIssue(reason.value) : null)
const nothing = computed(() => diff.value !== null && diff.value.changes.length === 0)
const restartNote = computed(() => (diff.value?.changes.length ?? 0) > 0)

async function load() {
  const target = props.version
  if (!target) return
  loading.value = true
  failure.value = null
  diff.value = null
  try {
    const result = await rpc.call('system.versionDiff', { id: target.id, against: 'current' })
    if (props.version?.id === target.id) diff.value = result
  } catch (error) {
    failure.value = error
  } finally {
    loading.value = false
  }
}

watch(() => [open.value, props.version?.id] as const, ([isOpen]) => {
  if (!isOpen) return
  reason.value = ''
  touched.value = false
  problem.value = ''
  void load()
}, { immediate: true })

async function restore() {
  touched.value = true
  if (!props.version || saving.value || reasonIssue(reason.value) || nothing.value) return
  saving.value = true
  problem.value = ''
  try {
    const created = await rpc.call('system.versionRestore', { id: props.version.id, reason: reason.value })
    open.value = false
    emit('restored', created)
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    const fields = Object.keys(violationErrors(info.details))
    if (fields.length > 0) problem.value = `This version no longer passes the checks for: ${fields.join(', ')}.`
    else if (info.status === 409 || info.status === 400) problem.value = info.message
    else notify.error(error, 'Could not restore')
  } finally {
    saving.value = false
  }
}

const title = computed(() => props.version ? `${props.mode === 'restore' ? 'Restore' : 'Compare'} version ${props.version.version}` : 'Version')
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="mode === 'restore' ? 'This creates a new version with the values below. History is not rewritten.' : 'What the current configuration would look like if this version were restored.'"
    :dismissible="!saving"
  >
    <template #body>
      <div class="flex flex-col gap-4" :aria-busy="loading">
        <SkeletonList v-if="loading" :rows="3" :lines="2" />
        <ErrorState v-else-if="failure" :error="failure" @retry="load" />
        <template v-else-if="diff">
          <p v-if="nothing" class="rounded-lg border border-dashed border-accented p-4 text-sm text-muted">
            Nothing would change: the current configuration already matches version {{ diff.version }}.
          </p>
          <template v-else>
            <p class="text-sm text-muted">
              {{ diff.changes.length }} {{ diff.changes.length === 1 ? 'setting' : 'settings' }} would change.
            </p>
            <SystemChangeList
              :changes="diff.changes"
              from-label="Now"
              :to-label="`Version ${diff.version}`"
              label="What restoring would change"
            />
            <p v-if="restartNote" class="text-xs text-muted">
              Some settings apply only after a restart.
            </p>
          </template>
        </template>

        <UFormField
          v-if="mode === 'restore' && diff && !nothing"
          label="Reason"
          required
          help="Kept in the history and the audit trail."
          :error="reasonError ?? undefined"
        >
          <UTextarea
            v-model="reason"
            :rows="2"
            :maxlength="500"
            class="w-full"
            :disabled="saving"
          />
        </UFormField>
        <UAlert
          v-if="problem"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-x"
          :description="problem"
          role="alert"
        />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p v-if="mode === 'restore'" class="text-xs text-muted">
          You may be asked to verify it is you.
        </p>
        <span v-else />
        <div class="flex justify-end gap-2">
          <UButton
            label="Close"
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="open = false"
          />
          <UButton
            v-if="mode === 'restore'"
            label="Restore"
            icon="i-lucide-undo-2"
            :loading="saving"
            :disabled="loading || !!failure || nothing || !diff"
            @click="restore"
          />
          <UButton
            v-else-if="version?.status === 'applied' && !nothing && diff"
            label="Restore this version"
            icon="i-lucide-undo-2"
            @click="$emit('restore')"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
