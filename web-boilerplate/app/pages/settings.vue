<script setup lang="ts">
import type { Settings } from '#shared/types/api'

definePageMeta({ permission: 'settings:read' })
useSeoMeta({ title: 'Settings' })

const route = useRoute()
const router = useRouter()
const { can } = usePermissions()
const { refresh: refreshStatus } = useSystemStatus()

const { data, error, refresh, loading, refreshing } = await useRpcData('settings.get', {}, { key: 'settings' })
const settings = ref<Settings | null>(data.value)

watch(data, (value) => {
  if (value) settings.value = value
})

const canEdit = computed(() => can('settings:update'))

const GROUPS = [
  {
    label: 'Availability',
    items: [
      { label: 'Features', value: 'features', icon: 'i-lucide-toggle-right' },
      { label: 'Maintenance', value: 'maintenance', icon: 'i-lucide-wrench' }
    ]
  },
  {
    label: 'Accounts',
    items: [
      { label: 'Sign-up & messages', value: 'signup', icon: 'i-lucide-user-plus' },
      { label: 'Two-step verification', value: 'mfa', icon: 'i-lucide-shield-check' }
    ]
  },
  {
    label: 'Data',
    items: [
      { label: 'Data retention', value: 'retention', icon: 'i-lucide-archive' }
    ]
  }
]
const TABS = GROUPS.flatMap(group => group.items)

const tab = computed({
  get: () => TABS.some(item => item.value === route.query.tab) ? String(route.query.tab) : 'features',
  set: (value: string) => {
    router.replace({ query: { ...route.query, tab: value } })
  }
})

function saved(next: Settings) {
  settings.value = next
  void refreshStatus()
}
</script>

<template>
  <PageShell id="settings" title="Settings">
    <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-5xl">
      <UAlert
        v-if="!canEdit"
        color="neutral"
        variant="subtle"
        icon="i-lucide-eye"
        description="You can view these settings but not change them."
      />
      <DataRegion
        label="settings"
        :loading="loading"
        :refreshing="refreshing"
        :error="error"
        @retry="refresh()"
      >
        <template #skeleton>
          <SkeletonForm nav :sections="[4]" />
        </template>

        <div v-if="settings" class="flex flex-col gap-4 sm:gap-6 lg:flex-row lg:items-start lg:gap-8">
          <SectionNav v-model="tab" :groups="GROUPS" label="Settings sections" />

          <div class="flex min-w-0 flex-1 flex-col gap-4 sm:gap-6">
            <SettingsFeatures
              v-if="tab === 'features'"
              :settings="settings"
              :can-edit="canEdit"
              @saved="saved"
            />
            <SettingsMfa
              v-else-if="tab === 'mfa'"
              :settings="settings"
              :can-edit="canEdit"
              @saved="saved"
            />
            <SettingsSignup
              v-else-if="tab === 'signup'"
              :settings="settings"
              :can-edit="canEdit"
              @saved="saved"
            />
            <SettingsRetention
              v-else-if="tab === 'retention'"
              :settings="settings"
              :can-edit="canEdit"
              @saved="saved"
            />
            <SettingsMaintenance
              v-else
              :settings="settings"
              :can-edit="canEdit"
              @saved="saved"
            />
          </div>
        </div>
      </DataRegion>
    </div>
  </PageShell>
</template>
