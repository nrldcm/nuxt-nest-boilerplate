<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { UserDevice } from '#shared/types/identity-spec'

const rpc = useRpc()
const notify = useNotify()

const { data, error, refresh, loading, refreshing } = await useRpcData('auth.devices', {}, { key: 'devices' })

const revoking = ref<UserDevice | null>(null)
const revokeOpen = computed({
  get: () => revoking.value !== null,
  set: (value: boolean) => {
    if (!value) revoking.value = null
  }
})
const busy = ref(false)

const editingId = ref<string | null>(null)
const draft = ref('')
const renameError = ref('')
const renaming = ref(false)

async function focusLater(id: string) {
  await nextTick()
  document.getElementById(id)?.focus()
}

function shownName(device: UserDevice): string {
  return device.name ?? device.label
}

function startRename(device: UserDevice) {
  editingId.value = device.id
  draft.value = shownName(device)
  renameError.value = ''
  void focusLater(`device-name-${device.id}`)
}

function cancelRename(device: UserDevice) {
  editingId.value = null
  renameError.value = ''
  void focusLater(`device-rename-${device.id}`)
}

/** `name` null goes back to the automatic name ("Chrome on Windows"). */
async function saveRename(device: UserDevice, automatic = false) {
  if (renaming.value) return
  const name = automatic ? null : draft.value.trim()
  if (name !== null && !name) {
    renameError.value = 'Enter a name.'
    return
  }
  if (name !== null && name.length > 60) {
    renameError.value = 'Use 60 characters or fewer.'
    return
  }
  if (name !== null && name === shownName(device)) {
    cancelRename(device)
    return
  }
  renaming.value = true
  renameError.value = ''
  try {
    await rpc.call('auth.deviceRename', { id: device.id, name })
    editingId.value = null
    await refresh()
    notify.success(name === null ? 'Using the automatic name' : 'Device renamed')
    void focusLater(`device-rename-${device.id}`)
  } catch (error) {
    const info = describeError(error)
    if (info.status === 400) renameError.value = info.fieldErrors.name ?? 'That name cannot be used. Try another.'
    else notify.error(error, 'Could not rename the device')
  } finally {
    renaming.value = false
  }
}

const blocking = ref<UserDevice | null>(null)
const blockOpen = computed({
  get: () => blocking.value !== null,
  set: (value: boolean) => {
    if (!value) blocking.value = null
  }
})
const acting = ref<string | null>(null)

async function act(device: UserDevice, op: 'auth.deviceUntrust' | 'auth.deviceBlock' | 'auth.deviceUnblock', title: string, description?: string) {
  if (acting.value) return
  acting.value = device.id
  try {
    await rpc.call(op, { id: device.id })
    blocking.value = null
    await refresh()
    notify.success(title, description)
  } catch (error) {
    notify.error(error)
  } finally {
    acting.value = null
  }
}

function actionsFor(device: UserDevice): DropdownMenuItem[][] {
  const name = shownName(device)
  const manage: DropdownMenuItem[] = []
  if (device.trusted) manage.push({ label: 'Stop trusting', icon: 'i-lucide-shield-off', onSelect: () => void act(device, 'auth.deviceUntrust', 'No longer trusted', `${name} will need a code at the next sign-in.`) })
  if (device.blocked) return [[{ label: 'Unblock', icon: 'i-lucide-lock-open', onSelect: () => void act(device, 'auth.deviceUnblock', 'Device unblocked', `${name} can sign in again.`) }]]
  const danger: DropdownMenuItem[] = [{ label: 'Remove', icon: 'i-lucide-trash-2', color: 'error', onSelect: () => {
    revoking.value = device
  } }]
  if (!device.current) danger.unshift({ label: 'Block', icon: 'i-lucide-ban', color: 'error', onSelect: () => {
    blocking.value = device
  } })
  return manage.length ? [manage, danger] : [danger]
}

async function revoke() {
  if (busy.value) return
  if (!revoking.value) return
  busy.value = true
  try {
    await rpc.call('auth.deviceRevoke', { id: revoking.value.id })
    revoking.value = null
    await refresh()
    notify.success('Device removed', 'It will need to sign in again.')
  } catch (error) {
    notify.error(error)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UPageCard
    title="Devices"
    description="Browsers and devices that signed in to your account. Block any you do not recognize."
    variant="subtle"
  >
    <DataRegion
      label="devices"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.length"
      empty-icon="i-lucide-monitor-smartphone"
      empty-title="No devices yet"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonList
          :rows="3"
          leading="icon"
          trailing="button"
          :framed="false"
        />
      </template>

      <ul class="flex flex-col divide-y divide-default">
        <li v-for="device in data" :key="device.id" class="flex flex-wrap items-center gap-3 py-3">
          <UIcon :name="device.blocked ? 'i-lucide-ban' : deviceIcon(device.deviceType)" class="size-5 shrink-0" :class="device.blocked ? 'text-error' : 'text-muted'" />
          <div class="min-w-0 flex-1">
            <div>
              <p v-if="editingId !== device.id" class="flex flex-wrap items-center gap-2 text-sm font-medium text-highlighted">
                {{ shownName(device) }}
                <UBadge
                  v-if="device.current"
                  color="primary"
                  variant="subtle"
                  size="sm"
                >
                  This device
                </UBadge>
                <UBadge
                  v-if="device.trusted"
                  color="success"
                  variant="subtle"
                  size="sm"
                >
                  Trusted until {{ formatDate(device.trustedUntil) }}
                </UBadge>
                <UBadge
                  v-if="device.blocked"
                  color="error"
                  variant="subtle"
                  size="sm"
                >
                  Blocked
                </UBadge>
              </p>
              <form
                v-else
                class="flex flex-col gap-2 py-1"
                @submit.prevent="saveRename(device)"
                @keydown.esc.stop="cancelRename(device)"
              >
                <UFormField
                  :label="`Name for ${device.label}`"
                  :error="renameError || undefined"
                  :ui="{ label: 'sr-only' }"
                >
                  <UInput
                    :id="`device-name-${device.id}`"
                    v-model="draft"
                    class="w-full max-w-sm"
                    maxlength="60"
                    autocomplete="off"
                    :disabled="renaming"
                    placeholder="For example: Work laptop"
                  />
                </UFormField>
                <div class="flex flex-wrap gap-2">
                  <UButton
                    type="submit"
                    label="Save name"
                    size="sm"
                    :loading="renaming"
                  />
                  <UButton
                    label="Cancel"
                    color="neutral"
                    variant="outline"
                    size="sm"
                    :disabled="renaming"
                    @click="cancelRename(device)"
                  />
                  <UButton
                    v-if="device.name"
                    label="Use automatic name"
                    color="neutral"
                    variant="ghost"
                    size="sm"
                    :disabled="renaming"
                    @click="saveRename(device, true)"
                  />
                </div>
              </form>
              <p v-if="device.name && editingId !== device.id" class="text-xs text-muted">
                Detected as {{ device.label }}
              </p>
              <p class="text-xs text-toned">
                {{ device.location?.label ?? 'Location unknown' }}
                <template v-if="device.lastIp">
                  · {{ device.lastIp }}
                </template>
              </p>
              <p class="text-xs text-muted">
                <time :datetime="device.lastSeenAt" :title="exactTime(device.lastSeenAt)">Last seen {{ relativeTime(device.lastSeenAt) }}</time>
                · First seen {{ formatDate(device.firstSeenAt) }}
              </p>
            </div>
          </div>
          <div class="flex shrink-0 gap-1">
            <UButton
              :id="`device-rename-${device.id}`"
              icon="i-lucide-pencil"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="`Rename ${shownName(device)}`"
              :disabled="editingId === device.id"
              @click="startRename(device)"
            />
            <UDropdownMenu :items="actionsFor(device)" :content="{ align: 'end' }">
              <UButton
                icon="i-lucide-ellipsis-vertical"
                color="neutral"
                variant="ghost"
                size="sm"
                :aria-label="`More actions for ${shownName(device)}`"
                :loading="acting === device.id"
              />
            </UDropdownMenu>
          </div>
        </li>
      </ul>
    </DataRegion>

    <ConfirmModal
      v-model:open="revokeOpen"
      title="Remove this device?"
      confirm-label="Remove device"
      color="error"
      :loading="busy"
      @confirm="revoke"
    >
      <p class="text-sm text-muted">
        {{ revoking?.label }} will be signed out and will no longer be trusted.
      </p>
    </ConfirmModal>

    <ConfirmModal
      v-model:open="blockOpen"
      title="Block this device?"
      confirm-label="Block device"
      color="error"
      :loading="acting !== null"
      @confirm="blocking && act(blocking, 'auth.deviceBlock', 'Device blocked', 'It was signed out and can no longer sign in.')"
    >
      <p class="text-sm text-muted">
        {{ blocking && shownName(blocking) }} will be signed out now and cannot sign in to your account, even with the right password. You can unblock it here at any time.
      </p>
    </ConfirmModal>
  </UPageCard>
</template>
