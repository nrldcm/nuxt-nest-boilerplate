<script setup lang="ts">
import type { ConfigItem } from '#shared/types/system-console'

const props = defineProps<{
  item: ConfigItem
  /** The unsaved new value; `null` means "remove the override"; `undefined` means no edit. */
  draftValue: string | null | undefined
  canWrite: boolean
  /** A problem with the value, from the check on this page or from the API. */
  error?: string
  /** When a secret was last changed, if known. */
  changedAt?: string | null
}>()

const emit = defineEmits<{
  change: [value: string | null]
  undo: []
}>()

const editing = ref(typeof props.draftValue === 'string')
const readOnly = computed(() => readOnlyReason(props.item, props.canWrite))
const edited = computed(() => props.draftValue !== undefined)
const secret = computed(() => props.item.type === 'secret')
const ids = computed(() => ({ desc: `cfg-${props.item.key}-desc`, error: `cfg-${props.item.key}-error`, state: `cfg-${props.item.key}-state` }))
const describedBy = computed(() => props.error ? `${ids.value.desc} ${ids.value.error}` : ids.value.desc)

const currentText = computed(() => secret.value ? secretText(props.item) : valueText(props.item, props.item.value))
const secretDetail = computed(() => {
  if (!secret.value || !props.item.isSet) return null
  if (props.item.source === 'override') return props.changedAt ? `Changed ${relativeTime(props.changedAt)}` : props.item.overrideVersion ? `Changed in version ${props.item.overrideVersion}` : null
  return props.item.source === 'env' ? 'Set in the env file' : null
})

const nextText = computed(() => {
  if (props.draftValue === undefined) return ''
  if (props.draftValue === null) return 'Back to the env file value or the default'
  return secret.value ? 'New secret (hidden)' : valueText(props.item, props.draftValue)
})

const editorValue = computed(() => props.draftValue ?? editorStart(props.item))

function onInput(value: string) {
  emit('change', value)
}

function remove() {
  editing.value = false
  emit('change', null)
}

function cancel() {
  editing.value = false
  emit('undo')
}

const reloadLabel = computed(() => props.item.reload === 'restart' ? 'Needs restart' : 'Applies in about 10 s')
</script>

<template>
  <li
    :id="`cfg-${item.key}`"
    class="flex flex-col gap-2 px-3 py-3 sm:px-4"
    :class="edited ? 'bg-primary/5' : ''"
  >
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 class="font-mono text-sm font-semibold break-all text-highlighted">
        {{ item.key }}
      </h3>
      <UBadge
        :label="SOURCE_LABELS[item.source]"
        color="neutral"
        variant="subtle"
        :title="SOURCE_HELP[item.source]"
      />
      <UBadge
        :label="reloadLabel"
        :color="item.reload === 'restart' ? 'warning' : 'neutral'"
        variant="subtle"
      />
      <UBadge
        v-if="item.restartRequired"
        label="Restart pending"
        color="warning"
        variant="solid"
        title="A saved change is waiting for a restart"
      />
      <UBadge
        v-if="secret"
        label="Secret"
        color="neutral"
        variant="outline"
        icon="i-lucide-key-round"
      />
      <UBadge
        v-if="readOnly && item.bootstrap"
        label="Read-only"
        color="neutral"
        variant="outline"
        icon="i-lucide-lock"
      />
      <UBadge
        v-if="edited"
        label="Edited"
        color="primary"
        variant="subtle"
      />
    </div>

    <p :id="ids.desc" class="text-sm text-muted">
      {{ item.description }}
    </p>

    <p v-if="readOnly" class="flex items-start gap-1.5 text-xs text-muted">
      <UIcon name="i-lucide-lock" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ readOnly }}</span>
    </p>

    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <dl class="flex min-w-0 flex-col gap-0.5 text-sm">
        <div class="flex flex-wrap items-baseline gap-x-2">
          <dt class="text-xs text-muted">
            Current
          </dt>
          <dd class="min-w-0 font-mono break-all text-default">
            {{ currentText }}<span v-if="secretDetail" class="font-sans text-xs text-muted"> · {{ secretDetail }}</span>
          </dd>
        </div>
        <div v-if="edited" :id="ids.state" class="flex flex-wrap items-baseline gap-x-2">
          <dt class="text-xs text-muted">
            New
          </dt>
          <dd class="min-w-0 font-mono break-all text-highlighted">
            {{ nextText }}
          </dd>
        </div>
      </dl>

      <div v-if="!readOnly" class="flex flex-wrap gap-1.5">
        <UButton
          v-if="!editing"
          :label="secret ? (item.isSet ? 'Replace' : 'Set') : 'Edit'"
          :aria-label="`${secret ? (item.isSet ? 'Replace' : 'Set') : 'Edit'} ${item.key}`"
          icon="i-lucide-pencil"
          color="neutral"
          variant="outline"
          size="sm"
          @click="editing = true"
        />
        <UButton
          v-if="item.source === 'override' && draftValue !== null"
          label="Remove override"
          :aria-label="`Remove the console override of ${item.key}`"
          icon="i-lucide-undo-2"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="remove"
        />
        <UButton
          v-if="edited"
          label="Undo"
          :aria-label="`Undo the edit of ${item.key}`"
          icon="i-lucide-rotate-ccw"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="cancel"
        />
        <UButton
          v-else-if="editing"
          label="Cancel"
          :aria-label="`Cancel editing ${item.key}`"
          color="neutral"
          variant="ghost"
          size="sm"
          @click="editing = false"
        />
      </div>
    </div>

    <div v-if="editing && !readOnly" class="flex flex-col gap-1">
      <SystemConfigEditor
        :item="item"
        :model-value="editorValue"
        :invalid="!!error"
        :described-by="describedBy"
        @update:model-value="onInput"
      />
      <p v-if="item.type === 'int'" class="text-xs text-muted">
        Use {{ limitsText(item) }}.
      </p>
      <p v-else-if="item.type === 'list'" class="text-xs text-muted">
        Press Enter or a comma after each item.
      </p>
      <p v-else-if="secret" class="text-xs text-muted">
        The value is sent once and never shown again.
      </p>
    </div>

    <p
      v-if="error"
      :id="ids.error"
      class="text-sm text-error"
      role="alert"
    >
      {{ error }}
    </p>
  </li>
</template>
