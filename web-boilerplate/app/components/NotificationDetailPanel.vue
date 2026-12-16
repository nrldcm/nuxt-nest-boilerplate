<script setup lang="ts">
import type { NotificationDetail } from '#shared/types/api'

const props = defineProps<{ detail: NotificationDetail }>()

const details = computed(() => props.detail.details)

const facts = computed(() => {
  const d = details.value
  const rows: Array<{ label: string, value: string }> = [{ label: 'When', value: exactTime(d?.occurredAt ?? props.detail.createdAt) }]
  const device = d?.device
  if (device) rows.push({ label: 'Device', value: device.label ?? [device.browser, device.os, device.type].filter(Boolean).join(' on ') })
  if (d?.ip) rows.push({ label: 'IP address', value: d.ip })
  if (d?.location) rows.push({ label: 'Approximate location', value: d.location })
  if (d?.actor) rows.push({ label: 'Done by', value: d.actor.role ? `${d.actor.name} (${d.actor.role})` : d.actor.name })
  return rows
})

const changes = computed(() => Object.entries(details.value?.changes ?? {}))

const links = computed(() => {
  const actions = details.value?.actions ?? []
  return actions.map(action => ({
    action,
    label: ACTION_LABELS[action] ?? 'Review',
    to: action === 'review-devices' ? '/profile?tab=devices' : action === 'review-security' ? '/profile?tab=methods' : '/profile?tab=account'
  }))
})
</script>

<template>
  <div class="flex flex-col gap-4 border-t border-default bg-elevated/30 p-4 text-sm">
    <p class="text-default">
      {{ detail.body }}
    </p>

    <dl class="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
      <template v-for="row in facts" :key="row.label">
        <dt class="text-muted">
          {{ row.label }}
        </dt>
        <dd class="text-highlighted">
          {{ row.value }}
        </dd>
      </template>
    </dl>

    <div v-if="changes.length" class="flex flex-col gap-1">
      <p class="text-xs font-medium text-muted">
        What changed
      </p>
      <ul class="flex flex-col gap-1">
        <li v-for="[key, value] in changes" :key="key" class="rounded-md bg-default px-2 py-1 ring ring-default">
          <span class="capitalize">{{ key }}</span>: {{ changeLabel(key, value) }}
        </li>
      </ul>
    </div>

    <div v-if="details?.attempts" class="flex flex-col gap-1">
      <p class="text-xs font-medium text-muted">
        {{ details.attempts.count }} {{ details.attempts.count === 1 ? 'attempt' : 'attempts' }} between {{ formatDateTime(details.attempts.firstAt) }} and {{ formatDateTime(details.attempts.lastAt) }}
      </p>
      <ul class="flex flex-col gap-1">
        <li v-for="attempt in details.attempts.recent" :key="attempt.at" class="rounded-md bg-default px-2 py-1 text-xs ring ring-default">
          {{ formatDateTime(attempt.at) }}<template v-if="attempt.ip">
            · {{ attempt.ip }}
          </template><template v-if="attempt.device">
            · {{ attempt.device }}
          </template>
        </li>
      </ul>
    </div>

    <div v-if="links.length" class="flex flex-wrap gap-2">
      <UButton
        v-for="link in links"
        :key="link.action"
        :label="link.label"
        :to="link.to"
        size="sm"
        :color="link.action === 'not-me' ? 'error' : 'neutral'"
        :variant="link.action === 'not-me' ? 'solid' : 'outline'"
      />
      <UButton
        v-if="details?.actions?.includes('not-me')"
        label="Sign out everywhere"
        to="/profile?tab=sessions"
        size="sm"
        color="neutral"
        variant="outline"
      />
    </div>
  </div>
</template>
