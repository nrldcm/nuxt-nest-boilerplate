<script setup lang="ts">
import type { NotificationCategory } from '#shared/types/api'
import type { NotificationChannelPreference, SecuritySettings } from '#shared/types/identity-spec'

const props = defineProps<{ settings: SecuritySettings }>()
const emit = defineEmits<{ changed: [] }>()

const rpc = useRpc()
const notify = useNotify()
const { enabled } = useSystemStatus()
const org = computed(() => props.settings.organization)

const CATEGORIES: NotificationCategory[] = ['security', 'account', 'system', 'app']
const DESCRIPTIONS: Record<NotificationCategory, string> = {
  security: 'Sign-ins, password and verification changes',
  account: 'Role, status and approval changes',
  system: 'Planned updates and announcements',
  app: 'Messages from apps you signed in to with single sign-on'
}

const alerts = ref(props.settings.newDeviceAlerts)
function copy(source: SecuritySettings['notificationPreferences']): Record<NotificationCategory, NotificationChannelPreference> {
  return JSON.parse(JSON.stringify(source))
}

const prefs = ref(copy(props.settings.notificationPreferences))
const saving = ref(false)

watch(() => props.settings, (next) => {
  alerts.value = next.newDeviceAlerts
  prefs.value = copy(next.notificationPreferences)
})

async function save(patch: { newDeviceAlerts?: boolean, notificationPreferences?: Partial<Record<NotificationCategory, NotificationChannelPreference>> }, rollback: () => void) {
  if (saving.value) return
  saving.value = true
  try {
    await rpc.call('auth.securitySettingsUpdate', patch)
    emit('changed')
  } catch (error) {
    rollback()
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}

function toggleAlerts(value: boolean) {
  const previous = alerts.value
  alerts.value = value
  void save({ newDeviceAlerts: value }, () => {
    alerts.value = previous
  })
}

function toggle(category: NotificationCategory, channel: keyof NotificationChannelPreference, value: boolean) {
  const previous = { ...prefs.value[category] }
  prefs.value[category] = { ...prefs.value[category], [channel]: value }
  void save({ notificationPreferences: { [category]: prefs.value[category] } }, () => {
    prefs.value[category] = previous
  })
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <UPageCard
      title="New sign-in alerts"
      description="Get an email whenever your account is used from a device we have not seen before."
      variant="subtle"
    >
      <p v-if="!org.newDeviceAlerts" class="text-xs text-muted">
        New-device emails are switched off for the whole organization.
      </p>
      <p v-else-if="!org.allowUserOptOut" class="text-xs text-muted">
        Your organization keeps these emails on for everyone.
      </p>
      <USwitch
        :model-value="alerts"
        label="Email me about new devices"
        :disabled="saving || !org.allowUserOptOut || !org.newDeviceAlerts"
        @update:model-value="toggleAlerts"
      />
    </UPageCard>

    <UPageCard
      title="How we contact you"
      description="Choose where each kind of message is sent. Critical security messages always appear in your inbox."
      variant="subtle"
    >
      <p v-if="!org.allowUserOptOut" class="text-xs text-muted">
        Your organization chooses how messages are sent, so these cannot be changed.
      </p>
      <ul class="flex flex-col divide-y divide-default">
        <li v-for="category in CATEGORIES" :key="category" class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p class="text-sm font-medium text-highlighted">
              {{ CATEGORY_LABELS[category] }}
            </p>
            <p class="text-xs text-muted">
              {{ DESCRIPTIONS[category] }}
            </p>
          </div>
          <div class="flex flex-wrap gap-4">
            <USwitch
              :model-value="prefs[category].inApp"
              label="In the app"
              :disabled="saving || !org.allowUserOptOut || !org.inApp"
              @update:model-value="toggle(category, 'inApp', $event)"
            />
            <USwitch
              :model-value="prefs[category].email"
              label="Email"
              :disabled="saving || !org.allowUserOptOut || !org.email || !enabled('notifications.email')"
              @update:model-value="toggle(category, 'email', $event)"
            />
            <USwitch
              :model-value="prefs[category].sms"
              label="Text message"
              :disabled="saving || !org.allowUserOptOut || !org.sms || !enabled('notifications.sms')"
              @update:model-value="toggle(category, 'sms', $event)"
            />
          </div>
        </li>
      </ul>
    </UPageCard>
  </div>
</template>
