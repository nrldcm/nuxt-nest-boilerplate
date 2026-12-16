<script setup lang="ts">
import type { ReviewRow } from '~/utils/system-config'

const props = defineProps<{
  rows: ReviewRow[]
  serviceLabel: string
  /** 2 when a second person has to approve before a change applies. */
  approvals: number
  saving: boolean
  reasonError?: string | null
}>()

const open = defineModel<boolean>('open', { default: false })
const reason = defineModel<string>('reason', { default: '' })

defineEmits<{
  confirm: []
}>()

const restartCount = computed(() => props.rows.filter(row => row.needsRestart).length)
const riskyCount = computed(() => props.rows.filter(row => row.risk).length)
</script>

<template>
  <UModal
    v-model:open="open"
    title="Review changes"
    :description="`${rows.length} ${rows.length === 1 ? 'setting' : 'settings'} on the ${serviceLabel} server. Check each one before you save.`"
    :dismissible="!saving"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UAlert
          v-if="riskyCount > 0"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="riskyCount === 1 ? 'One change is risky' : `${riskyCount} changes are risky`"
          description="They are marked below. Make sure you mean them."
        />

        <ul class="flex flex-col divide-y divide-default rounded-lg ring ring-default" aria-label="Changes to save">
          <li v-for="row in rows" :key="row.key" class="flex flex-col gap-1.5 p-3">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="font-mono text-sm font-semibold break-all text-highlighted">{{ row.key }}</span>
              <UBadge
                v-if="row.secret"
                label="Secret"
                color="neutral"
                variant="outline"
              />
              <UBadge
                v-if="row.needsRestart"
                label="Needs restart"
                color="warning"
                variant="subtle"
              />
            </div>
            <p class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono text-xs">
              <span class="rounded bg-error/10 px-1.5 py-0.5 break-all"><span class="sr-only">Old value: </span>{{ row.from }}</span>
              <UIcon name="i-lucide-arrow-right" class="size-3.5 shrink-0 self-center text-muted" aria-hidden="true" />
              <span class="sr-only">changes to</span>
              <span class="rounded bg-success/10 px-1.5 py-0.5 break-all"><span class="sr-only">New value: </span>{{ row.to }}</span>
            </p>
            <p v-if="row.risk" class="flex items-start gap-1.5 text-xs text-warning">
              <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span><span class="font-medium">Risky:</span> {{ row.risk }}</span>
            </p>
          </li>
        </ul>

        <p v-if="restartCount > 0" class="text-sm text-muted">
          {{ restartCount === 1 ? 'One setting applies' : `${restartCount} settings apply` }} only after a restart. You can restart from the Servers page.
        </p>
        <UAlert
          v-if="approvals >= 2"
          color="info"
          variant="subtle"
          icon="i-lucide-users"
          description="Approval is on: nothing applies until a second person approves this change."
        />

        <UFormField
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
            autofocus
            :disabled="saving"
          />
        </UFormField>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p class="text-xs text-muted">
          You may be asked to verify it is you.
        </p>
        <div class="flex justify-end gap-2">
          <UButton
            label="Back"
            color="neutral"
            variant="outline"
            :disabled="saving"
            @click="open = false"
          />
          <UButton
            label="Save changes"
            icon="i-lucide-save"
            :loading="saving"
            @click="$emit('confirm')"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
