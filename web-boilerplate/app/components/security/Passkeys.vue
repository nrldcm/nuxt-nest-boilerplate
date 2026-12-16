<script setup lang="ts">
import type { Passkey } from '#shared/types/identity-spec'

const rpc = useRpc()
const notify = useNotify()
const passkeys = usePasskeys()
const support = usePasskeySupport()
const { enabled } = useSystemStatus()

const { data, error, refresh, loading, refreshing } = await useRpcData('passkeys.list', {}, { key: 'passkeys' })

/** Passkeys can be added while at least one of the two switches is on. */
const switchedOn = computed(() => enabled('auth.passkey') || enabled('mfa.passkey'))
const unsupported = computed(() => support.checked.value && !support.supported.value)

const name = ref('')
const adding = ref(false)
const problem = ref('')

const renaming = ref<{ id: string, name: string } | null>(null)
const renameBusy = ref(false)
const renameError = ref('')

const removing = ref<Passkey | null>(null)
const removeOpen = computed({
  get: () => removing.value !== null,
  set: (value: boolean) => {
    if (!value) removing.value = null
  }
})
const removeBusy = ref(false)

onMounted(() => support.check())

async function add() {
  if (adding.value || !switchedOn.value) return
  problem.value = ''
  await support.check()
  if (!support.supported.value) {
    problem.value = PASSKEYS_UNSUPPORTED
    return
  }
  adding.value = true
  try {
    const created = await passkeys.register(name.value.trim() || undefined)
    name.value = ''
    await refresh()
    notify.success('Passkey added', `"${created.name}" can now be used to sign in.`)
  } catch (failure) {
    if (isStepUpCancelled(failure)) return
    const message = passkeyFailureMessage(failure, 'add')
    if (message) problem.value = message
  } finally {
    adding.value = false
  }
}

function startRename(passkey: Passkey) {
  renaming.value = { id: passkey.id, name: passkey.name }
  renameError.value = ''
}

async function saveRename() {
  const edit = renaming.value
  if (!edit || renameBusy.value) return
  const next = edit.name.trim()
  if (!next) {
    renameError.value = 'Enter a name.'
    return
  }
  renameBusy.value = true
  renameError.value = ''
  try {
    await rpc.call('passkeys.rename', { id: edit.id, name: next })
    renaming.value = null
    await refresh()
  } catch (failure) {
    renameError.value = describeError(failure).message
  } finally {
    renameBusy.value = false
  }
}

async function remove() {
  const target = removing.value
  if (!target || removeBusy.value) return
  removeBusy.value = true
  try {
    await rpc.call('passkeys.remove', { id: target.id })
    removing.value = null
    await refresh()
    notify.success('Passkey removed', 'Delete it on the device too if it is still listed there.')
  } catch (failure) {
    if (isStepUpCancelled(failure)) return
    removing.value = null
    notify.error(failure, 'Could not remove the passkey')
  } finally {
    removeBusy.value = false
  }
}

function details(passkey: Passkey): string {
  const used = passkey.lastUsedAt ? `Last used ${relativeTime(passkey.lastUsedAt)}` : 'Not used yet'
  return `Added ${relativeTime(passkey.createdAt)} · ${used}`
}
</script>

<template>
  <UPageCard
    title="Passkeys"
    description="Sign in with your fingerprint, face, screen lock or a security key. Nothing to type, and nothing a thief can guess."
    variant="subtle"
  >
    <UAlert
      v-if="!switchedOn"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      description="Passkeys are switched off for now. The ones you have are kept."
    />
    <UAlert
      v-else-if="unsupported"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :description="PASSKEYS_UNSUPPORTED"
      data-testid="passkey-unsupported"
    />
    <UAlert
      v-if="problem"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-x"
      :description="problem"
      role="alert"
      data-testid="passkey-problem"
    />

    <DataRegion
      label="passkeys"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-fingerprint"
      empty-title="No passkeys yet"
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonList
          :rows="1"
          leading="icon"
          trailing="button"
          :framed="false"
        />
      </template>

      <ul class="flex flex-col divide-y divide-default" data-testid="passkey-list">
        <li v-for="passkey in data?.items" :key="passkey.id" class="flex flex-col gap-2 py-3">
          <form v-if="renaming?.id === passkey.id" class="flex flex-wrap items-start gap-2" @submit.prevent="saveRename">
            <UFormField label="Name" :error="renameError" class="min-w-48 flex-1">
              <UInput
                v-model="renaming.name"
                maxlength="60"
                class="w-full"
                autofocus
                data-testid="passkey-rename-input"
              />
            </UFormField>
            <div class="flex gap-2 pt-6">
              <UButton
                type="submit"
                label="Save"
                size="sm"
                :loading="renameBusy"
                data-testid="passkey-rename-save"
              />
              <UButton
                label="Cancel"
                color="neutral"
                variant="outline"
                size="sm"
                :disabled="renameBusy"
                @click="renaming = null"
              />
            </div>
          </form>
          <div v-else class="flex items-center gap-3">
            <UIcon name="i-lucide-fingerprint" class="size-5 shrink-0" />
            <div class="min-w-0 flex-1">
              <p class="flex flex-wrap items-center gap-2 text-sm font-medium text-highlighted">
                <span class="truncate">{{ passkey.name }}</span>
                <UBadge color="neutral" variant="subtle" size="sm">
                  {{ passkey.deviceType === 'multiDevice' ? 'Syncs between your devices' : 'Stays on one device' }}
                </UBadge>
              </p>
              <p class="truncate text-xs text-muted">
                {{ details(passkey) }}
              </p>
            </div>
            <UButton
              label="Rename"
              color="neutral"
              variant="ghost"
              size="sm"
              :aria-label="`Rename ${passkey.name}`"
              @click="startRename(passkey)"
            />
            <UButton
              label="Remove"
              color="error"
              variant="subtle"
              size="sm"
              :aria-label="`Remove ${passkey.name}`"
              @click="removing = passkey"
            />
          </div>
        </li>
      </ul>
    </DataRegion>

    <form class="flex flex-wrap items-end gap-2" @submit.prevent="add">
      <UFormField label="Name for the new passkey" class="min-w-56 flex-1">
        <UInput
          v-model="name"
          maxlength="60"
          placeholder="Work laptop, or my phone"
          class="w-full"
          :disabled="adding || !switchedOn"
          data-testid="passkey-name"
        />
      </UFormField>
      <UButton
        type="submit"
        label="Add a passkey"
        icon="i-lucide-plus"
        :loading="adding"
        :disabled="!switchedOn || unsupported"
        data-testid="passkey-add"
      />
    </form>

    <ConfirmModal
      v-model:open="removeOpen"
      :title="`Remove ${removing?.name ?? 'this passkey'}?`"
      confirm-label="Remove"
      color="error"
      :loading="removeBusy"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        It can no longer be used to sign in or to confirm it is you. You will be asked to confirm it is you first.
      </p>
    </ConfirmModal>
  </UPageCard>
</template>
