<script setup lang="ts">
import type { Session } from '#shared/types/api'
import type { SessionAudience } from '~/utils/session-view'

const props = withDefaults(defineProps<{
  session: Session
  /** The server's clock now (milliseconds), so a wrong computer clock never shows a wrong status. */
  now: number
  audience?: SessionAudience
  /** Whether the person looking may sign this session out. */
  canEnd?: boolean
  busy?: boolean
}>(), { audience: 'self', canEnd: true })

const emit = defineEmits<{
  end: [session: Session]
  signOut: []
}>()

const titleId = useId()
const mine = computed(() => props.audience === 'self' && props.session.current)
const ended = computed(() => isEnded(props.session))
const status = computed(() => liveStatus(props.session, props.now))
const info = computed(() => statusInfo(status.value))
const title = computed(() => sessionTitle(props.session))
const app = computed(() => sessionApp(props.session))
const details = computed(() => showsDeviceDetails(props.session))
const appNote = computed(() => appAccessText(props.session))
const showEnd = computed(() => !ended.value && !mine.value && props.canEnd)
const endLabel = computed(() => props.audience === 'admin' ? 'End session' : 'Sign out')
const endAria = computed(() => `${endLabel.value}: ${title.value}${details.value ? `, ${locationText(props.session)}` : ''}`)
</script>

<template>
  <li
    :aria-labelledby="titleId"
    class="flex flex-col gap-3 rounded-lg p-3 ring ring-inset sm:flex-row sm:items-start sm:p-4"
    :class="mine ? 'bg-primary/5 ring-primary/40' : 'bg-default ring-default'"
    :data-testid="mine ? 'session-current' : 'session-item'"
  >
    <div class="flex min-w-0 flex-1 gap-3">
      <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-elevated text-muted">
        <UIcon :name="sessionIcon(session)" class="size-5" aria-hidden="true" />
      </span>

      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 :id="titleId" class="min-w-0 break-words text-sm font-medium text-highlighted">
            {{ title }}
          </h4>
          <UBadge
            v-if="mine"
            color="primary"
            variant="subtle"
            size="sm"
            icon="i-lucide-badge-check"
          >
            This device
          </UBadge>
          <UBadge
            :color="info.color"
            variant="subtle"
            size="sm"
            :icon="info.icon"
            data-testid="session-status"
          >
            {{ statusText(session, status, now) }}
          </UBadge>
        </div>

        <p v-if="details" class="break-words text-sm text-toned">
          <template v-if="app">
            {{ deviceTitle(session) }} ·
          </template>
          <span class="sr-only">Approximate location: </span>{{ locationText(session) }}<template v-if="session.ip">
            · IP address {{ session.ip }}
          </template>
        </p>
        <p v-if="appNote" class="text-sm text-muted" data-testid="session-app-note">
          {{ appNote }}
        </p>
        <p v-else class="text-sm text-muted">
          {{ signInText(session) }}
        </p>
        <p class="text-xs text-muted">
          <template v-if="ended">
            <span class="font-medium text-toned">{{ endReasonText(session.endReason, audience) }}</span>
            <template v-if="session.endedAt">
              ·
              <time :datetime="session.endedAt" :title="exactTime(session.endedAt)">{{ ago(session.endedAt, now) }}<span class="sr-only"> ({{ exactTime(session.endedAt) }})</span></time>
            </template>
            ·
          </template>
          Signed in
          <time :datetime="session.createdAt" :title="exactTime(session.createdAt)">{{ ago(session.createdAt, now) }}<span class="sr-only"> ({{ exactTime(session.createdAt) }})</span></time>
          <template v-if="!ended">
            · Last active
            <time :datetime="session.lastActiveAt" :title="exactTime(session.lastActiveAt)">{{ ago(session.lastActiveAt, now) }}<span class="sr-only"> ({{ exactTime(session.lastActiveAt) }})</span></time>
          </template>
        </p>
      </div>
    </div>

    <div v-if="mine || showEnd" class="flex shrink-0 sm:pl-2">
      <UButton
        v-if="mine"
        label="Sign out"
        icon="i-lucide-log-out"
        color="neutral"
        variant="outline"
        size="sm"
        class="w-full justify-center sm:w-auto"
        aria-label="Sign out of this device"
        :disabled="busy"
        @click="emit('signOut')"
      />
      <UButton
        v-else
        :label="endLabel"
        icon="i-lucide-log-out"
        color="error"
        variant="subtle"
        size="sm"
        class="w-full justify-center sm:w-auto"
        :aria-label="endAria"
        :disabled="busy"
        @click="emit('end', session)"
      />
    </div>
  </li>
</template>
