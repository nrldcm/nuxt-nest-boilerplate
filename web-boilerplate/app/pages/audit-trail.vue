<script setup lang="ts">
definePageMeta({ permission: 'audit-trail:read' })
useSeoMeta({ title: 'Audit trail' })

const filters = reactive({
  person: '',
  type: 'all',
  action: 'all',
  outcome: 'all' as 'all' | 'success' | 'denied' | 'failure',
  from: '',
  to: ''
})
const debounced = refDebounced(computed(() => JSON.stringify(filters)), 400)
const page = ref(1)
const limit = 20

const input = computed(() => {
  const f = JSON.parse(debounced.value) as typeof filters
  return {
    page: page.value,
    limit,
    ...(f.person.trim().length >= 2 ? { person: f.person.trim() } : {}),
    ...(f.type !== 'all' ? { type: f.type } : {}),
    ...(f.action !== 'all' ? { action: f.action } : {}),
    ...(f.outcome !== 'all' ? { outcome: f.outcome } : {}),
    ...(dayStart(f.from) ? { from: dayStart(f.from) } : {}),
    ...(dayEnd(f.to) ? { to: dayEnd(f.to) } : {})
  }
})

const { data, status, error, refresh, loading, refreshing } = await useRpcData('auditTrail.changes', input, { key: 'audit-trail-changes' })
const { data: options } = await useRpcData('auditTrail.filters', {}, { key: 'audit-trail-filters' })

watch(debounced, () => {
  page.value = 1
})

const typeItems = computed(() => [
  { label: 'Anything', value: 'all' },
  ...(options.value?.types ?? []).map(item => ({ label: item.label, value: item.value }))
])
const actionItems = computed(() => [
  { label: 'Any change', value: 'all' },
  ...(options.value?.actions ?? [])
    .filter(item => filters.type === 'all' || item.type === filters.type)
    .map(item => ({ label: item.label, value: item.value }))
])
const outcomeItems = [
  { label: 'Any result', value: 'all' },
  { label: 'Done', value: 'success' },
  { label: 'Not allowed', value: 'denied' },
  { label: 'Did not work', value: 'failure' }
]

// A change of kind can leave the chosen action out of the list.
watch(() => filters.type, () => {
  if (filters.action !== 'all' && !actionItems.value.some(item => item.value === filters.action)) filters.action = 'all'
})

const filtered = computed(() => Object.keys(input.value).length > 2)
const groups = computed(() => groupByDay(data.value?.items ?? []))

function reset() {
  Object.assign(filters, { person: '', type: 'all', action: 'all', outcome: 'all', from: '', to: '' })
}
</script>

<template>
  <PageShell id="audit-trail" title="Audit trail">
    <template #actions>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        aria-label="Refresh"
        :loading="status === 'pending'"
        @click="refresh()"
      />
    </template>

    <div class="flex flex-col gap-1">
      <p class="text-sm text-muted">
        Who changed what, when and from where. The newest changes come first.
      </p>
      <RetentionNote :days="options?.retention.auditTrailDays" />
    </div>

    <form
      class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6"
      role="search"
      aria-label="Filter the audit trail"
      @submit.prevent
    >
      <UFormField label="Person" class="xl:col-span-2">
        <UInput
          v-model="filters.person"
          icon="i-lucide-search"
          placeholder="Name or email"
          class="w-full"
        />
      </UFormField>
      <UFormField label="Kind of change">
        <USelect v-model="filters.type" :items="typeItems" class="w-full" />
      </UFormField>
      <UFormField label="What happened">
        <USelect v-model="filters.action" :items="actionItems" class="w-full" />
      </UFormField>
      <UFormField label="Result">
        <USelect v-model="filters.outcome" :items="outcomeItems" class="w-full" />
      </UFormField>
      <div class="grid grid-cols-2 gap-3 sm:col-span-2 lg:col-span-3 xl:col-span-2">
        <UFormField label="From">
          <UInput
            v-model="filters.from"
            type="date"
            :max="filters.to || undefined"
            class="w-full"
          />
        </UFormField>
        <UFormField label="Until">
          <UInput
            v-model="filters.to"
            type="date"
            :min="filters.from || undefined"
            class="w-full"
          />
        </UFormField>
      </div>
      <div v-if="filtered" class="sm:col-span-2 lg:col-span-3 xl:col-span-6">
        <UButton
          label="Clear filters"
          icon="i-lucide-x"
          color="neutral"
          variant="outline"
          size="sm"
          @click="reset"
        />
      </div>
    </form>

    <DataRegion
      label="audit trail"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-scroll-text"
      :empty-title="filtered ? 'Nothing matches these filters' : 'Nothing has been recorded yet'"
      :empty-text="filtered ? 'Try wider dates, or clear a filter.' : 'Changes to accounts, roles and settings will show up here.'"
      @retry="refresh()"
    >
      <template #skeleton>
        <div class="flex flex-col gap-3">
          <SkeletonBlock class="h-4 w-32" />
          <SkeletonList
            :rows="6"
            leading="icon"
            :lines="3"
          />
        </div>
      </template>

      <template #empty-actions>
        <UButton
          v-if="filtered"
          label="Clear filters"
          size="sm"
          color="neutral"
          variant="outline"
          @click="reset"
        />
      </template>

      <div class="flex flex-col gap-6">
        <section
          v-for="group in groups"
          :key="group.key"
          :aria-labelledby="`audit-day-${group.key}`"
        >
          <h2 :id="`audit-day-${group.key}`" class="mb-2 text-sm font-semibold text-highlighted">
            {{ group.label }}
          </h2>
          <ol class="flex flex-col gap-2">
            <AuditTrailEntry
              v-for="entry in group.items"
              :key="entry.id"
              :entry="entry"
            />
          </ol>
        </section>
      </div>

      <PaginationBar
        :page="page"
        :limit="limit"
        :total="data?.total ?? 0"
        @update:page="page = $event"
      />
    </DataRegion>
  </PageShell>
</template>
