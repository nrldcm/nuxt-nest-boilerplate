<script setup lang="ts">
import type { ConfigTarget, InstanceList, RestartMode, RestartResult, ServiceInstance } from '#shared/types/system-console'
import type { RestartTracker, RestartView } from '~/utils/system-restart'

const rpc = useRpc()
const { can } = usePermissions()
const { refresh: refreshStatus } = useSystemConsole()

const canRestart = computed(() => can('system:restart'))
const canReadConfig = computed(() => can('system:config:read'))

const { data, error, loading, refreshing, refresh } = useRpcData('system.instances', {}, { key: 'system-instances' })

/** The list on screen. Background checks replace it quietly; the first load and "Refresh" use the loading states. */
const list = ref<InstanceList | null>(data.value)
const checkFailed = ref(false)
watch(data, (value) => {
  if (value) list.value = value
})

const SERVICES: ConfigTarget[] = ['api', 'web']
const items = computed(() => list.value?.items ?? [])
const offReason = computed(() => restartOffReason(list.value?.restart, canRestart.value))

/* ----- which instances still run an older configuration */

const latest = ref<Partial<Record<ConfigTarget, number>>>({})
const waitingKeys = ref<Partial<Record<ConfigTarget, string[]>>>({})

async function loadConfigState() {
  if (!canReadConfig.value) return
  await Promise.all(SERVICES.map(async (service) => {
    try {
      const config = await rpc.call('system.config', { service })
      latest.value = { ...latest.value, [service]: config.version }
      waitingKeys.value = { ...waitingKeys.value, [service]: config.items.filter(item => item.restartRequired).map(item => item.key) }
    } catch {
      // Without it the page falls back to comparing versions only.
    }
  }))
}

const sections = computed(() => SERVICES.map((service) => {
  const rows = viewInstances(items.value.filter(item => item.service === service), latest.value[service], canReadConfig.value ? (waitingKeys.value[service] ?? null) : null)
  return { service, rows, live: rows.filter(row => row.status === 'online').length, waiting: waitingKeys.value[service] ?? [] }
}).filter(section => section.rows.length > 0))

/* ----- checking the list in the background */

let pollTimer: ReturnType<typeof setTimeout> | undefined
const tracker = shallowRef<RestartTracker | null>(null)
const view = ref<RestartView | null>(null)
let watchTimer: ReturnType<typeof setTimeout> | undefined
let failures = 0
let stopped = false

async function check() {
  if (tracker.value) return
  try {
    list.value = await rpc.call('system.instances', {})
    checkFailed.value = false
  } catch {
    checkFailed.value = true
  }
}

function schedule() {
  if (stopped) return
  pollTimer = setTimeout(async () => {
    if (document.visibilityState === 'visible') await check()
    schedule()
  }, INSTANCES_POLL_MS)
}

onMounted(() => {
  stopped = false
  schedule()
  void loadConfigState()
  document.addEventListener('visibilitychange', onVisible)
})

function onVisible() {
  if (document.visibilityState === 'visible') void check()
}

onBeforeUnmount(() => {
  stopped = true
  clearTimeout(pollTimer)
  clearTimeout(watchTimer)
  document.removeEventListener('visibilitychange', onVisible)
})

/* ----- restarting */

const restartOpen = ref(false)
const restartMode = ref<RestartMode>('rolling')
const restartService = ref<ConfigTarget>('api')
const restartInstance = ref<ServiceInstance | null>(null)

function askRestart(service: ConfigTarget, mode: RestartMode, instance: ServiceInstance | null = null) {
  restartService.value = service
  restartMode.value = mode
  restartInstance.value = instance
  restartOpen.value = true
}

const restartLive = computed(() => items.value.filter(item => item.service === restartService.value && item.status === 'online').length)

function started(result: RestartResult, instanceId: string | undefined) {
  tracker.value = startRestart(result, items.value, Date.now(), instanceId)
  view.value = currentView(tracker.value, Date.now())
  failures = 0
  clearTimeout(watchTimer)
  watchTimer = setTimeout(() => void follow(), restartPollDelay(0))
}

/** One reading of the instances while a restart is on. An API that does not answer is expected, not an error. */
async function follow() {
  const current = tracker.value
  if (!current || stopped) return
  let reading: ServiceInstance[] | null = null
  try {
    const answer = await rpc.call('system.instances', {})
    list.value = answer
    reading = answer.items
    failures = 0
  } catch {
    failures += 1
  }
  if (stopped || tracker.value !== current) return
  const next = observeRestart(current, reading, Date.now())
  tracker.value = next.tracker
  view.value = next.view
  if (isSettled(next.view)) {
    void loadConfigState()
    void refreshStatus()
    return
  }
  watchTimer = setTimeout(() => void follow(), restartPollDelay(failures))
}

function dismiss() {
  clearTimeout(watchTimer)
  tracker.value = null
  view.value = null
  void check()
}

const following = computed(() => tracker.value !== null && view.value !== null && !isSettled(view.value))
</script>

<template>
  <div class="flex flex-col gap-4 sm:gap-6">
    <UAlert
      v-if="offReason"
      color="neutral"
      variant="subtle"
      icon="i-lucide-power-off"
      title="Restart is off"
      :description="offReason"
    />

    <SystemRestartProgress
      v-if="view && tracker"
      :view="view"
      :service-label="SERVICE_LABELS[tracker.service]"
      @dismiss="dismiss"
    />

    <DataRegion
      label="servers"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!!list && items.length === 0"
      empty-title="No server has reported in"
      empty-text="Servers show up here once they start with the system console on. Only those seen in the last 24 hours are listed."
      empty-icon="i-lucide-server-off"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonList :rows="3" :lines="2" trailing="buttons" />
      </template>

      <div class="flex items-center justify-between gap-3">
        <p class="text-xs text-muted" role="status">
          <template v-if="checkFailed">
            Could not refresh just now. Showing the last list.
          </template>
          <template v-else>
            Checks again every {{ INSTANCES_POLL_MS / 1000 }} seconds.
          </template>
        </p>
        <UButton
          label="Refresh"
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="outline"
          size="sm"
          :loading="refreshing"
          @click="refresh()"
        />
      </div>

      <section
        v-for="section in sections"
        :key="section.service"
        :aria-labelledby="`servers-${section.service}`"
        class="flex flex-col gap-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 :id="`servers-${section.service}`" class="text-sm font-semibold text-highlighted">
            {{ SERVICE_TITLES[section.service] }}
            <span class="font-normal text-muted">({{ section.live }} online)</span>
          </h2>
          <div v-if="canRestart" class="flex flex-wrap gap-2">
            <UButton
              :label="RESTART_MODE_LABELS.rolling"
              icon="i-lucide-rotate-cw"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="!!offReason || following || section.live === 0"
              @click="askRestart(section.service, 'rolling')"
            />
            <UButton
              :label="RESTART_MODE_LABELS.all"
              icon="i-lucide-power"
              color="error"
              variant="outline"
              size="sm"
              :disabled="!!offReason || following || section.live === 0"
              @click="askRestart(section.service, 'all')"
            />
          </div>
        </div>

        <UAlert
          v-if="section.waiting.length > 0"
          color="warning"
          variant="subtle"
          icon="i-lucide-rotate-cw"
          title="A restart is needed to apply saved changes"
          :description="section.waiting.join(', ')"
        />

        <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default">
          <li v-for="row in section.rows" :key="row.id" class="flex flex-col gap-2 p-3 sm:p-4">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 class="font-mono text-sm font-semibold break-all text-highlighted">
                {{ row.hostname }}
              </h3>
              <UBadge
                :label="INSTANCE_STATUS_LABELS[row.status]"
                :color="INSTANCE_STATUS_COLORS[row.status]"
                variant="subtle"
              />
              <UBadge
                v-if="row.current"
                label="Answering you"
                color="neutral"
                variant="outline"
                title="This is the server that answered this page"
              />
              <UBadge
                v-if="row.needsRestart"
                label="Needs restart"
                color="warning"
                variant="solid"
                title="It still runs an older configuration"
              />
              <UBadge
                v-else-if="row.behind"
                label="Older config"
                color="neutral"
                variant="outline"
                title="Newer settings exist, but none of them needs a restart"
              />
            </div>

            <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
              <div>
                <dt class="text-muted">
                  Version
                </dt>
                <dd class="font-mono text-default">
                  {{ row.version }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Settings version
                </dt>
                <dd class="font-mono text-default">
                  {{ row.configVersion }}<span v-if="latest[row.service] !== undefined && row.behind" class="font-sans text-muted"> (latest {{ latest[row.service] }})</span>
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Up for
                </dt>
                <dd class="text-default" :title="`Started ${exactTime(row.startedAt)}`">
                  {{ formatUptime(row.uptimeSeconds) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Memory
                </dt>
                <dd class="text-default">
                  {{ formatMemory(row.memoryMb) }}
                </dd>
              </div>
            </dl>

            <div v-if="canRestart && row.status === 'online'" class="flex">
              <UButton
                label="Restart this server"
                :aria-label="`Restart ${row.hostname}`"
                icon="i-lucide-rotate-cw"
                color="neutral"
                variant="outline"
                size="sm"
                :disabled="!!offReason || following"
                @click="askRestart(row.service, 'single', row)"
              />
            </div>
          </li>
        </ul>
      </section>
    </DataRegion>

    <SystemRestartModal
      v-model:open="restartOpen"
      :service="restartService"
      :mode="restartMode"
      :instance="restartInstance"
      :live="restartLive"
      @started="started"
    />
  </div>
</template>
