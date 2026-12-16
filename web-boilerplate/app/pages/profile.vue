<script setup lang="ts">
useSeoMeta({ title: 'Profile & security' })

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { me } = useAuth()
const password = useFormErrors()

const [{ data: mfa, refresh: refreshMfa, loading: mfaLoading }, { data: settings, refresh: refreshSettings, error: settingsError, loading: settingsLoading, refreshing: settingsRefreshing }] = await Promise.all([
  useRpcData('auth.mfaStatus', {}, { key: 'mfa-status' }),
  useRpcData('auth.securitySettings', {}, { key: 'security-settings' })
])

const GROUPS = [
  {
    label: 'Account',
    items: [
      { label: 'Profile & password', value: 'account', icon: 'i-lucide-user-round' },
      { label: 'Notifications', value: 'notifications', icon: 'i-lucide-bell' },
      { label: 'Linked accounts', value: 'social', icon: 'i-lucide-link' }
    ]
  },
  {
    label: 'Security',
    items: [
      { label: 'Sign-in methods', value: 'methods', icon: 'i-lucide-shield-check' },
      { label: 'Method order', value: 'order', icon: 'i-lucide-list-ordered' },
      { label: 'Devices', value: 'devices', icon: 'i-lucide-monitor-smartphone' },
      { label: 'Sessions', value: 'sessions', icon: 'i-lucide-monitor-check' }
    ]
  }
]
const TABS = GROUPS.flatMap(group => group.items)

const tab = computed({
  get: () => TABS.some(item => item.value === route.query.tab) ? String(route.query.tab) : 'account',
  set: (value: string) => {
    router.replace({ query: { ...route.query, tab: value, linked: undefined } })
  }
})

async function changed() {
  await Promise.all([refreshMfa(), refreshSettings()])
}

const pw = reactive({ currentPassword: '', newPassword: '', confirm: '' })
const changing = ref(false)

async function changePassword() {
  if (changing.value) return
  password.reset()
  if (pw.newPassword !== pw.confirm) {
    password.fieldErrors.value = { confirm: 'Passwords do not match' }
    return
  }
  changing.value = true
  try {
    await rpc.call('auth.changePassword', { currentPassword: pw.currentPassword, newPassword: pw.newPassword })
    me.value = null
    await navigateTo({ path: '/login', query: { reason: 'password' } })
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    password.apply(info)
    if (Object.keys(info.fieldErrors).length === 0) notify.error(error)
  } finally {
    changing.value = false
  }
}
</script>

<template>
  <PageShell id="profile" title="Profile & security">
    <div v-if="me" class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-5xl">
      <div class="flex flex-col gap-4 sm:gap-6 lg:flex-row lg:items-start lg:gap-8">
        <SectionNav v-model="tab" :groups="GROUPS" label="Profile sections" />

        <div class="flex min-w-0 flex-1 flex-col gap-4 sm:gap-6">
          <template v-if="tab === 'account'">
            <SecurityContactDetails @changed="changed" />
            <UPageCard
              title="Password"
              description="Changing your password signs you out everywhere."
              variant="subtle"
            >
              <form class="flex max-w-sm flex-col gap-4" @submit.prevent="changePassword">
                <UAlert
                  v-if="password.formError.value"
                  color="error"
                  variant="subtle"
                  :description="password.formError.value"
                  role="alert"
                />
                <UFormField label="Current password" :error="password.fieldErrors.value.currentPassword">
                  <PasswordInput
                    v-model="pw.currentPassword"
                    class="w-full"
                    autocomplete="current-password"
                  />
                </UFormField>
                <UFormField label="New password" :error="password.fieldErrors.value.newPassword">
                  <PasswordInput
                    v-model="pw.newPassword"
                    class="w-full"
                    autocomplete="new-password"
                  />
                </UFormField>
                <PasswordStrength :password="pw.newPassword" :personal="[me.email.split('@')[0] ?? '', me.firstName, me.lastName]" />
                <UFormField label="Confirm new password" :error="password.fieldErrors.value.confirm">
                  <PasswordInput
                    v-model="pw.confirm"
                    class="w-full"
                    autocomplete="new-password"
                  />
                </UFormField>
                <UButton
                  type="submit"
                  label="Change password"
                  class="w-fit"
                  :loading="changing"
                  :disabled="!pw.currentPassword || !pw.newPassword"
                />
              </form>
            </UPageCard>
          </template>

          <SecurityDevices v-else-if="tab === 'devices'" />
          <SecuritySocial v-else-if="tab === 'social'" />
          <SecuritySessions v-else-if="tab === 'sessions'" />

          <DataRegion
            v-else
            label="security settings"
            :loading="settingsLoading || mfaLoading"
            :refreshing="settingsRefreshing"
            :error="settingsError"
            @retry="changed"
          >
            <template #skeleton>
              <SkeletonForm :sections="[3]" />
            </template>

            <template v-if="settings">
              <SecurityMethods
                v-if="tab === 'methods'"
                :settings="settings"
                :mfa="mfa"
                @changed="changed"
              />
              <SecurityOrder v-else-if="tab === 'order'" :settings="settings" @changed="changed" />
              <SecurityNotifications v-else-if="tab === 'notifications'" :settings="settings" @changed="changed" />
            </template>
          </DataRegion>
        </div>
      </div>
    </div>
  </PageShell>
</template>
