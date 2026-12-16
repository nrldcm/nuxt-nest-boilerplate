<script setup lang="ts">
import type { AccessDecision } from '#shared/types/api'

definePageMeta({ permission: 'policies:simulate' })
useSeoMeta({ title: 'Simulate access' })

const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const canUsers = can('users:read')
const canPermissions = can('permissions:read')
const { data: users, loading: usersLoading } = await useRpcData('users.list', { limit: 100, sort: 'email', order: 'asc' }, { key: 'simulate-users', enabled: canUsers })
const { data: permissions, loading: permissionsLoading } = await useRpcData('permissions.list', {}, { enabled: canPermissions })

const userItems = computed(() => (users.value?.items ?? []).map(u => ({ label: `${fullName(u)} <${u.email}>`, value: u.id })))
const { catalog } = useRuleCatalog()
const actionItems = computed(() => actionGroups(permissions.value ?? [], { catalog: catalog.value, wildcards: false }))

const form = reactive({
  userId: '',
  action: '',
  resourceMode: 'none' as 'none' | 'record' | 'attributes',
  resourceId: '',
  resourceText: '',
  ip: '',
  localHour: undefined as number | undefined,
  localDay: undefined as number | undefined
})

const days = WEEK_ORDER.map(day => ({ label: WEEKDAYS[day], value: day }))
const hours = Array.from({ length: 24 }, (_, hour) => ({ label: formatHour(hour), value: hour }))

const result = ref<AccessDecision | null>(null)
const loading = ref(false)

async function run() {
  reset()
  result.value = null
  const attributes = parseJsonObject(form.resourceText)
  if (form.resourceMode === 'attributes' && (!attributes.ok || typeof attributes.value !== 'object' || Array.isArray(attributes.value))) {
    fieldErrors.value = { resource: 'Enter a JSON object of attribute values' }
    return
  }
  const environment = {
    ...(form.ip.trim() ? { ip: form.ip.trim() } : {}),
    ...(form.localHour !== undefined ? { localHour: form.localHour } : {}),
    ...(form.localDay !== undefined ? { localDay: form.localDay } : {})
  }
  loading.value = true
  try {
    result.value = await rpc.call('policies.simulate', {
      userId: form.userId.trim(),
      action: form.action.trim(),
      ...(form.resourceMode === 'record' && form.resourceId.trim() ? { resourceId: form.resourceId.trim() } : {}),
      ...(form.resourceMode === 'attributes' && attributes.ok ? { resource: attributes.value as Record<string, string | number | boolean | null> } : {}),
      ...(Object.keys(environment).length ? { environment } : {})
    })
  } catch (error) {
    const info = describeError(error)
    apply(info)
    if (Object.keys(info.fieldErrors).length === 0) notify.error(error)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <PageShell id="simulate" title="Simulate access">
    <template #actions>
      <UButton
        label="Policies"
        to="/policies"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
    </template>

    <div class="grid gap-4 lg:grid-cols-2">
      <UPageCard
        title="Scenario"
        description="Evaluate the full decision (deny policies, grants, allow policies, conditions) for any user."
        variant="subtle"
      >
        <form class="flex flex-col gap-4" @submit.prevent="run">
          <UAlert
            v-if="formError"
            color="error"
            variant="subtle"
            :description="formError"
          />

          <UFormField label="Evaluate as" required :error="fieldErrors.userId">
            <USelectMenu
              v-if="canUsers"
              v-model="form.userId"
              :items="userItems"
              :loading="usersLoading"
              value-key="value"
              class="w-full"
              placeholder="Select a user"
            />
            <UInput
              v-else
              v-model="form.userId"
              class="w-full"
              placeholder="User id (UUID)"
            />
          </UFormField>

          <UFormField label="Action" required :error="fieldErrors.action">
            <USelectMenu
              v-if="canPermissions"
              v-model="form.action"
              :items="actionItems"
              :loading="permissionsLoading"
              value-key="value"
              :filter-fields="['label', 'value', 'group']"
              :ui="{ itemDescription: 'font-mono text-xs' }"
              class="w-full"
              placeholder="Select an action"
            />
            <UInput
              v-else
              v-model="form.action"
              class="w-full"
              placeholder="users:update"
            />
          </UFormField>

          <UFormField label="Resource" :error="fieldErrors.resource ?? fieldErrors.resourceId">
            <div class="flex flex-col gap-2">
              <USelect
                v-model="form.resourceMode"
                :items="[
                  { label: 'No resource (route-level)', value: 'none' },
                  { label: 'A stored record by id', value: 'record' },
                  { label: 'Custom attributes', value: 'attributes' }
                ]"
                class="w-full"
              />
              <UInput
                v-if="form.resourceMode === 'record'"
                v-model="form.resourceId"
                class="w-full"
                placeholder="Record id (UUID)"
              />
              <UTextarea
                v-if="form.resourceMode === 'attributes'"
                v-model="form.resourceText"
                :rows="4"
                class="w-full"
                :ui="{ base: 'font-mono text-xs' }"
                placeholder="{&quot;department&quot;: &quot;sales&quot;, &quot;status&quot;: &quot;active&quot;}"
              />
            </div>
          </UFormField>

          <div class="grid gap-3 sm:grid-cols-3">
            <UFormField label="Network address" :error="fieldErrors['environment.ip']">
              <UInput v-model="form.ip" class="w-full" placeholder="Yours" />
            </UFormField>
            <UFormField label="Time of day" :error="fieldErrors['environment.localHour']">
              <USelect
                v-model="form.localHour"
                :items="hours"
                class="w-full"
                placeholder="Now"
              />
            </UFormField>
            <UFormField label="Day" :error="fieldErrors['environment.localDay']">
              <USelect
                v-model="form.localDay"
                :items="days"
                class="w-full"
                placeholder="Today"
              />
            </UFormField>
          </div>
          <p v-if="catalog" class="-mt-2 text-xs text-muted">
            Day and time follow the clock in {{ catalog.timeZone }}.
          </p>

          <UButton
            type="submit"
            label="Simulate"
            icon="i-lucide-flask-conical"
            class="w-fit"
            :loading="loading"
            :disabled="!form.userId || !form.action"
          />
        </form>
      </UPageCard>

      <UPageCard
        title="Decision"
        variant="subtle"
      >
        <p v-if="!result" class="text-sm text-muted">
          Run a simulation to see the decision and why it was made.
        </p>
        <div v-else class="flex flex-col gap-4">
          <div class="flex items-center gap-2">
            <UBadge
              :color="result.allowed ? 'success' : 'error'"
              size="lg"
              variant="subtle"
            >
              {{ result.allowed ? 'Allowed' : 'Denied' }}
            </UBadge>
            <UBadge color="neutral" variant="outline">
              {{ result.reason }}
            </UBadge>
            <UBadge
              v-if="result.conditional"
              color="warning"
              variant="subtle"
            >
              depends on the record
            </UBadge>
          </div>
          <dl class="grid gap-3 text-sm">
            <div>
              <dt class="text-muted">
                Granted by
              </dt>
              <dd class="flex flex-wrap gap-1 mt-1">
                <UBadge
                  v-for="item in result.grantedBy"
                  :key="item"
                  color="success"
                  variant="subtle"
                >
                  {{ item }}
                </UBadge>
                <span v-if="!result.grantedBy.length" class="text-dimmed">-</span>
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Denied by
              </dt>
              <dd class="flex flex-wrap gap-1 mt-1">
                <UBadge
                  v-for="item in result.deniedBy"
                  :key="item"
                  color="error"
                  variant="subtle"
                >
                  {{ item }}
                </UBadge>
                <span v-if="!result.deniedBy.length" class="text-dimmed">-</span>
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Allowed fields
              </dt>
              <dd class="text-highlighted">
                {{ result.fields ? result.fields.join(', ') : 'all' }}
              </dd>
            </div>
          </dl>
          <div>
            <p class="text-sm text-muted mb-1">
              Evaluated context
            </p>
            <JsonView :value="result.evaluated" />
          </div>
        </div>
      </UPageCard>
    </div>
  </PageShell>
</template>
