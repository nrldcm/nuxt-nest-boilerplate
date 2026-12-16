<script setup lang="ts">
useSeoMeta({ title: 'Dashboard' })

const { me } = useAuth()
const { can } = usePermissions()

const canUsers = can('users:read')
const canRoles = can('roles:read')
const canPolicies = can('policies:read')
const canTrail = can('audit-trail:read')
const canLogs = can('audit-logs:read')

const { data: users, refresh: refreshUsers, loading: usersLoading, refreshing: usersRefreshing } = await useRpcData('users.list', { limit: 1 }, { enabled: canUsers })
const { data: roles, loading: rolesLoading } = await useRpcData('roles.list', {}, { enabled: canRoles })
const { data: policies, loading: policiesLoading } = await useRpcData('policies.list', { limit: 1 }, { enabled: canPolicies })
const { data: trail, error: trailError, refresh: refreshTrail, loading: trailLoading, refreshing: trailRefreshing } = await useRpcData('auditTrail.changes', { limit: 8 }, { enabled: canTrail })
const { data: summary, error: summaryError, refresh: refreshSummary, loading: summaryLoading, refreshing: summaryRefreshing } = await useRpcData('auditLogs.summary', {}, { enabled: canLogs })

const loading = computed(() => usersLoading.value || rolesLoading.value || policiesLoading.value || trailLoading.value || summaryLoading.value)
const refreshing = computed(() => usersRefreshing.value || trailRefreshing.value || summaryRefreshing.value)

async function refreshAll() {
  if (refreshing.value || loading.value) return
  await Promise.all([refreshUsers(), refreshTrail(), refreshSummary()])
}

const stats = computed(() => [
  { title: 'Users', icon: 'i-lucide-users', value: users.value?.total, to: '/users', show: canUsers },
  { title: 'Roles', icon: 'i-lucide-user-cog', value: roles.value?.length, to: '/roles', show: canRoles },
  { title: 'Policies', icon: 'i-lucide-scale', value: policies.value?.total, to: '/policies', show: canPolicies },
  { title: 'Requests (24h)', icon: 'i-lucide-activity', value: summary.value?.total, to: '/request-logs', show: canLogs }
].filter(stat => stat.show))

const statusClass = computed(() => (summary.value?.byStatusClass ?? []).map(item => ({ label: item.key, count: item.count })))
const methods = computed(() => (summary.value?.byMethod ?? []).map(item => ({ label: item.key, count: item.count })))
</script>

<template>
  <PageShell id="dashboard" title="Dashboard">
    <template #actions>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        aria-label="Refresh"
        :loading="refreshing"
        @click="refreshAll"
      />
    </template>

    <div>
      <h2 class="text-lg font-semibold text-highlighted">
        Welcome back, {{ me?.firstName }}
      </h2>
      <p class="text-sm text-muted">
        Signed in as {{ me?.roles.map(r => r.name).join(', ') }}.
      </p>
    </div>

    <DataRegion
      label="the dashboard"
      :loading="loading"
      :refreshing="refreshing"
      class="flex-none"
    >
      <template #skeleton>
        <div class="flex flex-col gap-4 sm:gap-6">
          <UPageGrid v-if="stats.length" class="lg:grid-cols-4 gap-4 sm:gap-6 lg:gap-px">
            <SkeletonStats v-for="stat in stats" :key="stat.title" />
          </UPageGrid>
          <div v-if="canLogs" class="grid gap-4 lg:grid-cols-3">
            <SkeletonStats kind="summary" class="lg:col-span-1" />
            <SkeletonStats kind="chart" chart-class="h-55" class="lg:col-span-2" />
          </div>
          <SkeletonStats v-if="canTrail" kind="list" :rows="8" />
        </div>
      </template>

      <UPageGrid v-if="stats.length" class="lg:grid-cols-4 gap-4 sm:gap-6 lg:gap-px">
        <UPageCard
          v-for="stat in stats"
          :key="stat.title"
          :icon="stat.icon"
          :title="stat.title"
          :to="stat.to"
          variant="subtle"
          :ui="{
            container: 'gap-y-1.5',
            wrapper: 'items-start',
            leading: 'p-2.5 rounded-full bg-primary/10 ring ring-inset ring-primary/25 flex-col',
            title: 'font-normal text-muted text-xs uppercase'
          }"
          class="lg:rounded-none first:rounded-l-lg last:rounded-r-lg hover:z-1"
        >
          <span class="text-2xl font-semibold text-highlighted">
            {{ stat.value === undefined ? '-' : formatNumber(stat.value) }}
          </span>
        </UPageCard>
      </UPageGrid>

      <div v-if="canLogs" class="grid gap-4 lg:grid-cols-3">
        <UCard class="lg:col-span-1" :ui="{ body: 'flex flex-col gap-3' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              Request summary, last 24 hours
            </p>
          </template>
          <ErrorState v-if="summaryError" :error="summaryError" @retry="refreshSummary()" />
          <template v-else-if="summary">
            <dl class="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt class="text-muted">
                  Requests
                </dt>
                <dd class="text-xl font-semibold text-highlighted">
                  {{ formatNumber(summary.total) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Error rate (5xx)
                </dt>
                <dd class="text-xl font-semibold text-highlighted">
                  {{ formatPercent(summary.errorRate) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Avg latency
                </dt>
                <dd class="text-xl font-semibold text-highlighted">
                  {{ summary.averageDurationMs }} ms
                </dd>
              </div>
              <div>
                <dt class="text-muted">
                  Slowest
                </dt>
                <dd class="text-xl font-semibold text-highlighted">
                  {{ summary.maxDurationMs }} ms
                </dd>
              </div>
            </dl>
            <UChart
              v-if="statusClass.length"
              type="donut"
              :data="statusClass"
              index="label"
              :categories="[{ key: 'count', label: 'Requests' }]"
              :height="180"
              aria-label="Requests by status class"
            />
          </template>
        </UCard>

        <UCard class="lg:col-span-2" :ui="{ body: 'flex flex-col gap-3' }">
          <template #header>
            <p class="text-xs text-muted uppercase">
              Requests by method
            </p>
          </template>
          <UChart
            v-if="methods.length"
            type="bar"
            :data="methods"
            index="label"
            :categories="[{ key: 'count', label: 'Requests' }]"
            :height="220"
            aria-label="Requests by method"
          />
          <p v-else class="text-sm text-muted">
            No requests recorded in this period.
          </p>
        </UCard>
      </div>

      <UCard v-if="canTrail" :ui="{ body: 'p-0 sm:p-0' }">
        <template #header>
          <div class="flex items-center justify-between">
            <p class="text-xs text-muted uppercase">
              Recent activity
            </p>
            <UButton
              label="View all"
              to="/audit-trail"
              variant="link"
              color="neutral"
              size="xs"
            />
          </div>
        </template>
        <ErrorState
          v-if="trailError"
          class="m-4"
          :error="trailError"
          @retry="refreshTrail()"
        />
        <ul v-else-if="trail?.items.length" class="divide-y divide-default">
          <li
            v-for="entry in trail.items"
            :key="entry.id"
            class="flex items-center justify-between gap-3 px-4 py-3 text-sm"
          >
            <div class="min-w-0">
              <p class="font-medium text-highlighted">
                {{ entry.summary }}
              </p>
              <p class="text-xs text-muted truncate">
                <time :datetime="entry.at" :title="exactTime(entry.at)">{{ relativeTime(entry.at) }}</time><template v-if="entry.ip">
                  from {{ entry.ip }}
                </template>
              </p>
            </div>
            <UBadge
              v-if="entry.outcome !== 'success'"
              :color="entry.outcome === 'denied' ? 'warning' : 'error'"
              variant="subtle"
              size="sm"
            >
              {{ outcomeLabel(entry.outcome) }}
            </UBadge>
          </li>
        </ul>
        <p v-else class="p-4 text-sm text-muted">
          No activity yet.
        </p>
      </UCard>
    </DataRegion>

    <UAlert
      v-if="!stats.length && !canTrail"
      color="neutral"
      variant="subtle"
      icon="i-lucide-info"
      title="Welcome"
      description="Your role has no dashboard widgets. Use your profile to manage your password and two-step verification."
    />
  </PageShell>
</template>
