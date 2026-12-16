<script setup lang="ts">
import { FILTER_DEFS } from '~/utils/system-config'
import type { ConfigItem, ConfigTarget } from '#shared/types/system-console'
import type { ConfigDraft, ConfigFilters } from '~/utils/system-config'

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { data: consoleStatus, refresh: refreshStatus } = useSystemConsole()

const canWrite = computed(() => can('system:config:write'))
const service = computed<ConfigTarget>(() => route.query.service === 'web' ? 'web' : 'api')
const serviceLabel = computed(() => SERVICE_LABELS[service.value])

const { data, error, refresh, loading, refreshing } = useRpcData('system.config', () => ({ service: service.value }), { key: 'system-config', keepPrevious: false })
const items = computed<ConfigItem[]>(() => data.value?.items ?? [])

/* ----- what is on screen: area, search, filters */

const search = ref('')
const filters = ref<ConfigFilters>({ ...NO_FILTERS })
const draft = ref<ConfigDraft>({})
const groups = computed(() => groupCounts(items.value, draft.value))
const area = computed({
  get: () => groups.value.some(entry => entry.group === route.query.area) ? String(route.query.area) : (groups.value[0]?.group ?? ''),
  set: (value: string) => {
    void router.replace({ query: { ...route.query, area: value } })
  }
})
const navGroups = computed(() => [{
  label: `${serviceLabel.value} settings`,
  items: groups.value.map(entry => ({
    label: `${entry.group} (${entry.count}${entry.edited ? `, ${entry.edited} edited` : ''})`,
    value: entry.group,
    icon: CONFIG_GROUP_ICONS[entry.group] ?? 'i-lucide-settings'
  }))
}])

const filtering = computed(() => search.value.trim() !== '' || activeFilterCount(filters.value) > 0)
const visible = computed(() => filterItems(items.value, {
  search: search.value,
  filters: filters.value,
  group: filtering.value ? null : area.value,
  canWrite: canWrite.value
}))
const sections = computed(() => groups.value
  .map(entry => ({ group: entry.group, items: visible.value.filter(item => item.group === entry.group) }))
  .filter(entry => entry.items.length > 0))

function clearFilters() {
  search.value = ''
  filters.value = { ...NO_FILTERS }
}

function setService(next: ConfigTarget) {
  if (dirty.value || next === service.value) return
  clearFilters()
  void router.replace({ query: { service: next === 'api' ? undefined : next } })
}

/* ----- the draft */

const serverErrors = ref<Record<string, string>>({})
/** Secrets that were dropped from the page when a save was sent: they have to be typed again. */
const retype = ref<string[]>([])
/** Changes on every submit so the rows start fresh (secret inputs empty and closed). */
const generation = ref(0)
const dirty = computed(() => draftCount(draft.value) > 0)
const issues = computed(() => draftIssues(items.value, draft.value))
const issueCount = computed(() => Object.keys(issues.value).length)
const { open: leaveOpen, leave } = useUnsavedGuard(dirty)

const rowError = (key: string) => serverErrors.value[key] ?? issues.value[key]
const secretTimes = ref<Record<number, string>>({})
const changedAt = (item: ConfigItem) => item.overrideVersion === null ? null : (secretTimes.value[item.overrideVersion] ?? null)

function forget(key: string) {
  if (key in serverErrors.value) serverErrors.value = Object.fromEntries(Object.entries(serverErrors.value).filter(([name]) => name !== key))
  retype.value = retype.value.filter(name => name !== key)
}

function onChange(item: ConfigItem, value: string | null) {
  draft.value = item.type === 'secret' && value === ''
    ? withoutDraftValue(draft.value, item.key)
    : withDraftValue(item, draft.value, value)
  forget(item.key)
}

function onUndo(item: ConfigItem) {
  draft.value = withoutDraftValue(draft.value, item.key)
  forget(item.key)
}

function discard() {
  draft.value = {}
  serverErrors.value = {}
  retype.value = []
  generation.value += 1
}

watch(data, () => {
  draft.value = pruneDraft(items.value, draft.value)
})

watch(service, () => {
  discard()
  clearFilters()
})

/** When a secret was last changed: the date of the version that holds its override. */
watch(() => [data.value?.version, service.value, items.value.some(item => item.type === 'secret' && item.source === 'override')] as const, async ([, target, wanted]) => {
  if (!import.meta.client) return
  if (!wanted) {
    secretTimes.value = {}
    return
  }
  try {
    const page = await rpc.call('system.versions', { service: target, status: 'applied', limit: 100 })
    secretTimes.value = Object.fromEntries(page.items.map(version => [version.version, version.appliedAt ?? version.createdAt]))
  } catch {
    // The date is only a convenience: without it the row says which version changed the secret.
    secretTimes.value = {}
  }
}, { immediate: true })

/* ----- review and save */

const review = computed(() => buildReview(items.value, draft.value))
const reviewOpen = ref(false)
const reason = ref('')
const reasonTouched = ref(false)
const saving = ref(false)
const conflict = ref(false)
const reasonError = computed(() => reasonTouched.value ? reasonIssue(reason.value) : null)

async function goTo(key: string) {
  const item = items.value.find(entry => entry.key === key)
  if (!item) return
  clearFilters()
  await router.replace({ query: { ...route.query, area: item.group } })
  await nextTick()
  const row = document.getElementById(`cfg-${key}`)
  row?.scrollIntoView({ block: 'center' })
  row?.querySelector<HTMLElement>('input, button, [role="switch"], [role="combobox"]')?.focus()
}

function openReview() {
  if (issueCount.value > 0) {
    void goTo(Object.keys(issues.value)[0]!)
    return
  }
  reasonTouched.value = false
  reviewOpen.value = true
}

async function save() {
  reasonTouched.value = true
  if (saving.value || reasonIssue(reason.value)) return
  const request = buildChangeRequest(service.value, items.value, draft.value, reason.value)
  // From here on no secret value is kept in the page: it only lives in the request being sent.
  const { draft: rest, dropped } = dropSecrets(items.value, draft.value)
  draft.value = rest
  generation.value += 1
  serverErrors.value = {}
  conflict.value = false
  saving.value = true
  try {
    const version = await rpc.call('system.configChange', request)
    const restart = review.value.some(row => row.needsRestart)
    draft.value = {}
    retype.value = []
    reason.value = ''
    reviewOpen.value = false
    if (version.status === 'pending') notify.success('Sent for approval', `Version ${version.version} applies when another person approves it.`)
    else notify.success('Saved', `Version ${version.version} is applied.${restart ? ' Some settings apply after a restart.' : ''}`)
    await Promise.all([refresh(), refreshStatus()])
  } catch (failure) {
    retype.value = dropped
    if (isStepUpCancelled(failure)) return
    const info = describeError(failure)
    const fields = violationErrors(info.details)
    if (Object.keys(fields).length > 0) {
      serverErrors.value = fields
      reviewOpen.value = false
      void goTo(Object.keys(fields)[0]!)
    } else if (info.status === 409) {
      conflict.value = true
      reviewOpen.value = false
    } else {
      notify.error(failure, 'Could not save')
    }
  } finally {
    request.changes = []
    saving.value = false
  }
}

function reload() {
  conflict.value = false
  discard()
  void refresh()
}

/* ----- banners */

const safeMode = computed(() => consoleStatus.value?.safeMode.active ?? false)
const approvals = computed(() => consoleStatus.value?.approvals ?? 1)
const pendingHere = computed(() => consoleStatus.value?.pending.filter(entry => entry.service === service.value).length ?? 0)
const restartWaiting = computed(() => items.value.filter(item => item.restartRequired).map(item => item.key))
const errorList = computed(() => Object.keys(serverErrors.value))
</script>

<template>
  <div class="flex flex-col gap-4 sm:gap-6">
    <div class="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Which server to configure" class="flex gap-1">
        <UButton
          v-for="target in (['api', 'web'] as ConfigTarget[])"
          :key="target"
          :label="`${SERVICE_LABELS[target]} server`"
          color="neutral"
          :variant="service === target ? 'soft' : 'outline'"
          :aria-pressed="service === target"
          :disabled="dirty && service !== target"
          @click="setService(target)"
        />
      </div>
      <p v-if="dirty" class="text-xs text-muted">
        Save or discard your changes to switch server.
      </p>
    </div>

    <UAlert
      v-if="!canWrite"
      color="neutral"
      variant="subtle"
      icon="i-lucide-eye"
      description="You can view these settings but not change them."
    />
    <UAlert
      v-if="safeMode"
      color="warning"
      variant="subtle"
      icon="i-lucide-shield-alert"
      title="Safe mode is on"
      description="The API ignores every override saved here until SYSTEM_CONFIG_SAFE_MODE is turned off. Values below may not be what is running."
    />
    <UAlert
      v-if="approvals >= 2"
      color="info"
      variant="subtle"
      icon="i-lucide-users"
      title="Changes need a second person"
      description="A saved change waits until another person approves it."
    >
      <template v-if="pendingHere > 0" #actions>
        <UButton
          :label="`${pendingHere} waiting for approval`"
          to="/system/history"
          color="neutral"
          variant="outline"
          size="sm"
        />
      </template>
    </UAlert>
    <UAlert
      v-if="restartWaiting.length > 0"
      color="warning"
      variant="subtle"
      icon="i-lucide-rotate-cw"
      :title="`${restartWaiting.length} saved ${restartWaiting.length === 1 ? 'change waits' : 'changes wait'} for a restart`"
      :description="restartWaiting.join(', ')"
    >
      <template v-if="can('system:restart') || can('system:config:read')" #actions>
        <UButton
          label="Go to servers"
          to="/system/servers"
          color="neutral"
          variant="outline"
          size="sm"
        />
      </template>
    </UAlert>
    <ConflictAlert v-if="conflict" what="configuration" @reload="reload" />
    <UAlert
      v-if="retype.length > 0"
      color="warning"
      variant="subtle"
      icon="i-lucide-key-round"
      title="Enter these secrets again"
      :description="`Secrets are not kept in the page after you save. Nothing was saved for: ${retype.join(', ')}.`"
    />
    <UAlert
      v-if="errorList.length > 0"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-x"
      :title="errorList.length === 1 ? 'One setting is not valid' : `${errorList.length} settings are not valid`"
      description="Fix them and save again."
      role="alert"
    >
      <template #actions>
        <UButton
          v-for="key in errorList"
          :key="key"
          :label="key"
          color="neutral"
          variant="outline"
          size="sm"
          class="font-mono"
          @click="goTo(key)"
        />
      </template>
    </UAlert>

    <DataRegion
      label="settings"
      :announce="false"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonForm nav :sections="[4]" />
      </template>

      <div v-if="data" class="flex flex-col gap-4 sm:gap-6 lg:flex-row lg:items-start lg:gap-8">
        <SectionNav v-model="area" :groups="navGroups" label="Setting areas" />

        <div class="flex min-w-0 flex-1 flex-col gap-4">
          <div class="flex flex-col gap-3">
            <UInput
              v-model="search"
              type="search"
              icon="i-lucide-search"
              placeholder="Search by name or description"
              aria-label="Search settings"
              autocomplete="off"
              class="w-full"
            >
              <template v-if="search" #trailing>
                <UButton
                  icon="i-lucide-x"
                  color="neutral"
                  variant="link"
                  size="sm"
                  aria-label="Clear search"
                  @click="search = ''"
                />
              </template>
            </UInput>
            <div role="group" aria-label="Filters" class="flex flex-wrap gap-2">
              <UButton
                v-for="filter in FILTER_DEFS"
                :key="filter.key"
                :label="filter.label"
                :title="filter.help"
                color="neutral"
                size="sm"
                :variant="filters[filter.key] ? 'soft' : 'outline'"
                :icon="filters[filter.key] ? 'i-lucide-check' : undefined"
                :aria-pressed="filters[filter.key]"
                @click="filters[filter.key] = !filters[filter.key]"
              />
            </div>
            <p class="text-xs text-muted" role="status">
              {{ visible.length }} of {{ items.length }} settings{{ filtering ? ', from all areas' : '' }}
            </p>
          </div>

          <div
            v-if="visible.length === 0"
            class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-accented p-10 text-center"
          >
            <UIcon name="i-lucide-search-x" class="size-6 text-muted" />
            <p class="text-sm font-medium text-highlighted">
              No settings match
            </p>
            <p class="text-xs text-muted">
              Try other words or turn a filter off.
            </p>
            <UButton
              label="Clear search and filters"
              color="neutral"
              variant="outline"
              size="sm"
              @click="clearFilters"
            />
          </div>

          <section
            v-for="entry in sections"
            :key="entry.group"
            :aria-labelledby="`area-${entry.group.replace(/\W+/g, '-')}`"
            class="flex flex-col gap-2"
          >
            <h2 :id="`area-${entry.group.replace(/\W+/g, '-')}`" class="text-sm font-semibold text-highlighted">
              {{ entry.group }}
              <span class="font-normal text-muted">({{ entry.items.length }})</span>
            </h2>
            <ul class="flex flex-col divide-y divide-default overflow-hidden rounded-lg ring ring-default">
              <SystemConfigRow
                v-for="item in entry.items"
                :key="`${item.key}:${generation}`"
                :item="item"
                :draft-value="draft[item.key]"
                :can-write="canWrite"
                :error="rowError(item.key)"
                :changed-at="changedAt(item)"
                @change="onChange(item, $event)"
                @undo="onUndo(item)"
              />
            </ul>
          </section>
        </div>
      </div>
    </DataRegion>

    <div
      v-if="dirty"
      class="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-default p-3 shadow-lg ring ring-default"
      role="region"
      aria-label="Unsaved changes"
    >
      <p class="text-sm text-highlighted">
        {{ draftCount(draft) }} unsaved {{ draftCount(draft) === 1 ? 'change' : 'changes' }}
        <span v-if="issueCount > 0" class="text-error"> · {{ issueCount }} to fix</span>
      </p>
      <div class="flex gap-2">
        <UButton
          label="Discard"
          color="neutral"
          variant="outline"
          @click="discard"
        />
        <UButton
          label="Review changes"
          icon="i-lucide-list-checks"
          @click="openReview"
        />
      </div>
    </div>

    <SystemReviewModal
      v-model:open="reviewOpen"
      v-model:reason="reason"
      :rows="review"
      :service-label="serviceLabel"
      :approvals="approvals"
      :saving="saving"
      :reason-error="reasonError"
      @confirm="save"
    />
    <SystemLeaveModal v-model:open="leaveOpen" what="settings changes" @leave="leave" />
  </div>
</template>
