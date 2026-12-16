<script setup lang="ts">
import type { Session } from '#shared/types/api'

const props = withDefaults(defineProps<{
  /** Set it to show the sessions of that user (administrators). Left out, it shows your own. */
  userId?: string
  /** Administrators without the permission to end sessions get a read-only list. */
  canEnd?: boolean
}>(), { userId: undefined, canEnd: true })

const rpc = useRpc()
const notify = useNotify()
const toast = useToast()
const { signOut } = useAuth()

const admin = computed(() => !!props.userId)
const audience = computed(() => admin.value ? 'admin' : 'self')
const { view, now, reload, loadMore, setIncludeEnded } = useSessionList(admin.value ? () => props.userId! : undefined)

const others = computed(() => view.value.open.filter(session => !session.current || admin.value))
const current = computed(() => admin.value ? undefined : view.value.open.find(session => session.current))
const nothing = computed(() => view.value.open.length === 0 && (!view.value.includeEnded || view.value.ended.length === 0))

const ending = ref<Session | null>(null)
const endOpen = computed({
  get: () => ending.value !== null,
  set: (value: boolean) => {
    if (!value && !busy.value) ending.value = null
  }
})
const everywhereOpen = ref(false)
const busy = ref(false)

const showEnded = computed({
  get: () => view.value.includeEnded,
  set: (value: boolean) => {
    void setIncludeEnded(value)
  }
})

const endTitle = computed(() => admin.value ? 'End this session?' : 'Sign out of this session?')
const endText = computed(() => {
  const name = ending.value ? sessionTitle(ending.value) : 'This session'
  return admin.value
    ? `${name} will be signed out within a few seconds. The person is told that an administrator ended it, and has to sign in again on that device.`
    : `${name} will be signed out within a few seconds and has to sign in again.`
})

function plural(count: number): string {
  return `${count} ${count === 1 ? 'session' : 'sessions'}`
}

async function endOne() {
  const target = ending.value
  if (!target || busy.value) return
  busy.value = true
  try {
    if (props.userId) await rpc.call('users.revokeSession', { id: props.userId, sid: target.id })
    else await rpc.call('sessions.revoke', { id: target.id })
    notify.success(admin.value ? 'Session ended' : 'Signed out', `${sessionTitle(target)} was signed out.`)
  } catch (error) {
    if (describeError(error).status === 404) notify.success('Already signed out', 'That session had already ended.')
    else if (!isStepUpCancelled(error)) notify.error(error, admin.value ? 'Could not end the session' : 'Could not sign out')
  } finally {
    busy.value = false
    ending.value = null
    await reload()
  }
}

async function endOthers() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await rpc.call('sessions.revokeOthers')
    notify.success(result.revoked === 0 ? 'No other sessions' : 'Signed out everywhere else', result.revoked === 0 ? 'You are not signed in anywhere else.' : `${plural(result.revoked)} signed out. You stay signed in here.`)
  } catch (error) {
    const info = describeError(error)
    if (info.status === 409 && info.errorCode === 'session_unknown') {
      toast.add({
        title: 'Could not sign out other sessions',
        description: 'This sign-in is not tracked yet. Sign out and sign in again, then try again.',
        color: 'error',
        icon: 'i-lucide-circle-x',
        duration: 8000
      })
    } else if (!isStepUpCancelled(error)) {
      notify.error(error, 'Could not sign out other sessions')
    }
  } finally {
    busy.value = false
    everywhereOpen.value = false
    await reload()
  }
}
</script>

<template>
  <UPageCard
    :title="admin ? 'Sessions' : 'Where you are signed in'"
    :description="admin ? 'Every browser and device this person is signed in on, with approximate location. Updates while you look.' : 'Every browser and device signed in to your account. Sign out of any you do not recognize.'"
    variant="subtle"
  >
    <div class="flex flex-col gap-4">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <USwitch
          v-model="showEnded"
          label="Show signed-out sessions"
          description="Sessions that ended in the last 30 days."
        />
        <UButton
          v-if="!admin"
          label="Sign out everywhere else"
          icon="i-lucide-shield-off"
          color="error"
          variant="subtle"
          class="w-full justify-center sm:w-auto"
          :disabled="others.length === 0 || busy"
          @click="everywhereOpen = true"
        />
      </div>

      <UAlert
        v-if="view.refreshFailed"
        color="warning"
        variant="subtle"
        icon="i-lucide-wifi-off"
        title="Could not refresh just now"
        description="This is the last list we received. We will keep trying."
        role="status"
        :actions="[{ label: 'Try now', color: 'neutral', variant: 'outline', onClick: () => reload() }]"
      />

      <DataRegion
        label="sessions"
        :loading="view.loading"
        :error="view.error"
        :empty="nothing"
        empty-icon="i-lucide-monitor-check"
        empty-title="No active sessions"
        empty-text="Nobody is signed in right now."
        @retry="reload()"
      >
        <template #skeleton>
          <SkeletonList
            :rows="3"
            leading="icon"
            trailing="buttons"
            :lines="3"
          />
        </template>

        <div class="flex flex-col gap-6">
          <div v-if="current" class="flex flex-col gap-2">
            <h3 class="sr-only">
              This device
            </h3>
            <ul class="flex flex-col gap-2">
              <SessionsItem
                :session="current"
                :now="now"
                audience="self"
                :busy="busy"
                @sign-out="signOut()"
              />
            </ul>
          </div>

          <div v-if="others.length > 0" class="flex flex-col gap-2">
            <h3 :class="admin ? 'sr-only' : 'text-xs font-medium uppercase tracking-wide text-muted'">
              {{ admin ? 'Signed in now' : 'Other sessions' }}
            </h3>
            <ul class="flex flex-col gap-2">
              <SessionsItem
                v-for="session in others"
                :key="session.id"
                :session="session"
                :now="now"
                :audience="audience"
                :can-end="canEnd"
                :busy="busy"
                @end="ending = $event"
              />
            </ul>
          </div>
          <p v-else-if="!admin && current && !view.includeEnded" class="text-sm text-muted">
            You are not signed in anywhere else.
          </p>

          <div v-if="view.includeEnded && view.ended.length > 0" class="flex flex-col gap-2">
            <h3 class="text-xs font-medium uppercase tracking-wide text-muted">
              Signed out
            </h3>
            <ul class="flex flex-col gap-2">
              <SessionsItem
                v-for="session in view.ended"
                :key="session.id"
                :session="session"
                :now="now"
                :audience="audience"
                :can-end="false"
              />
            </ul>
            <div v-if="view.nextCursor" class="flex flex-col items-start gap-2">
              <UButton
                label="Show more"
                icon="i-lucide-chevron-down"
                color="neutral"
                variant="outline"
                :loading="view.loadingMore"
                @click="loadMore()"
              />
              <p v-if="view.moreFailed" class="text-xs text-error" role="status">
                Could not load more. Try again.
              </p>
            </div>
          </div>
          <p v-else-if="view.includeEnded && view.ended.length === 0" class="text-sm text-muted">
            No sessions have been signed out in the last 30 days.
          </p>
        </div>
      </DataRegion>
    </div>

    <ConfirmModal
      v-model:open="endOpen"
      :title="endTitle"
      :confirm-label="admin ? 'End session' : 'Sign out'"
      color="error"
      :loading="busy"
      @confirm="endOne"
    >
      <p class="text-sm text-muted">
        {{ endText }}
      </p>
    </ConfirmModal>

    <ConfirmModal
      v-model:open="everywhereOpen"
      title="Sign out everywhere else?"
      confirm-label="Sign out everywhere else"
      color="error"
      :loading="busy"
      @confirm="endOthers"
    >
      <p class="text-sm text-muted">
        Every other browser and device is signed out and has to sign in again. You stay signed in on this device.
      </p>
    </ConfirmModal>
  </UPageCard>
</template>
