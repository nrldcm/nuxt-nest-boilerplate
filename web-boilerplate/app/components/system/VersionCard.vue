<script setup lang="ts">
import type { ConfigVersion } from '#shared/types/system-console'

const props = defineProps<{
  version: ConfigVersion
  canWrite: boolean
  /** The signed-in person, so a change they proposed cannot be approved by them. */
  me?: string
}>()

defineEmits<{
  compare: []
  restore: []
  approve: []
  reject: []
}>()

const SHOWN = 4
const expanded = ref(false)
const shown = computed(() => expanded.value ? props.version.changes : props.version.changes.slice(0, SHOWN))
const hidden = computed(() => props.version.changes.length - SHOWN)
const decision = computed(() => canDecide(props.version, props.me, props.canWrite))
const restorable = computed(() => canRestore(props.version, props.canWrite))
const titleId = computed(() => `version-${props.version.id}`)
</script>

<template>
  <article :aria-labelledby="titleId" class="flex flex-col gap-3 p-3 sm:p-4">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 :id="titleId" class="text-sm font-semibold text-highlighted">
        Version {{ version.version }}
      </h3>
      <UBadge :label="STATUS_LABELS[version.status]" :color="STATUS_COLORS[version.status]" variant="subtle" />
      <UBadge
        v-if="version.restoredFromVersion !== null"
        :label="`Restore of version ${version.restoredFromVersion}`"
        color="neutral"
        variant="outline"
        icon="i-lucide-history"
      />
    </div>

    <p class="text-xs text-muted">
      <span class="text-default">{{ version.createdBy?.name ?? 'Unknown' }}</span>
      ·
      <time :datetime="version.createdAt" :title="exactTime(version.createdAt)">{{ formatDateTime(version.createdAt) }} ({{ relativeTime(version.createdAt) }})</time>
      <template v-if="version.approvedBy">
        · Approved by <span class="text-default">{{ version.approvedBy.name }}</span>
      </template>
    </p>

    <p class="text-sm text-default">
      <span class="sr-only">Reason: </span>“{{ version.reason }}”
    </p>

    <SystemChangeList v-if="shown.length > 0" :changes="shown" :label="`Changes in version ${version.version}`" />
    <p v-else class="text-xs text-muted">
      No setting changed.
    </p>
    <UButton
      v-if="hidden > 0"
      :label="expanded ? 'Show fewer' : `Show ${hidden} more`"
      color="neutral"
      variant="link"
      size="sm"
      class="self-start px-0"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    />

    <p v-if="decision.why" class="flex items-start gap-1.5 text-xs text-muted">
      <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ decision.why }}</span>
    </p>

    <div class="flex flex-wrap gap-2">
      <UButton
        v-if="version.status === 'pending'"
        label="Approve"
        icon="i-lucide-check"
        size="sm"
        :disabled="!decision.approve"
        :aria-label="`Approve version ${version.version}`"
        @click="$emit('approve')"
      />
      <UButton
        v-if="version.status === 'pending'"
        label="Reject"
        icon="i-lucide-x"
        color="error"
        variant="outline"
        size="sm"
        :disabled="!decision.reject"
        :aria-label="`Reject version ${version.version}`"
        @click="$emit('reject')"
      />
      <UButton
        v-if="version.status === 'applied'"
        label="Compare with current"
        icon="i-lucide-git-compare"
        color="neutral"
        variant="outline"
        size="sm"
        :aria-label="`Compare version ${version.version} with the current configuration`"
        @click="$emit('compare')"
      />
      <UButton
        v-if="restorable"
        label="Restore"
        icon="i-lucide-undo-2"
        color="neutral"
        variant="outline"
        size="sm"
        :aria-label="`Restore version ${version.version}`"
        @click="$emit('restore')"
      />
    </div>
  </article>
</template>
