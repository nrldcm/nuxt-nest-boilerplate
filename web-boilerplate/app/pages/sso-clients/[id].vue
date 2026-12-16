<script setup lang="ts">
import type { SsoClientWithSecret } from '#shared/types/api'

definePageMeta({ permission: 'sso-clients:read' })

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { fieldErrors, formError, apply, reset } = useFormErrors()
const origin = useRequestURL().origin

const id = computed(() => String(route.params.id))
const { data: client, error, refresh, loading, refreshing } = await useRpcData('ssoClients.get', () => ({ id: id.value }), { key: 'sso-client', keepPrevious: false })

useSeoMeta({ title: () => client.value?.name ?? 'App' })

const canManage = computed(() => can('sso-clients:manage'))
const draft = ref<SsoClientDraft>(draftOf())
const errors = computed(() => errorsByField(fieldErrors.value))
const conflict = ref(false)
const saving = ref(false)
const rotateOpen = ref(false)
const rotating = ref(false)
const rotated = ref<SsoClientWithSecret | null>(null)
const secretOpen = computed({
  get: () => !!rotated.value,
  set: (value) => {
    if (!value) rotated.value = null
  }
})
const deleteOpen = ref(false)
const deleting = ref(false)

function hydrate() {
  if (client.value) draft.value = draftOf(client.value)
}

watch(client, hydrate, { immediate: true })

const dirty = computed(() => !!client.value && JSON.stringify(draft.value) !== JSON.stringify(draftOf(client.value)))

async function reload() {
  conflict.value = false
  reset()
  await refresh()
  hydrate()
}

async function save() {
  if (!client.value) return
  saving.value = true
  reset()
  try {
    client.value = await rpc.call('ssoClients.update', {
      id: id.value,
      name: draft.value.name.trim(),
      redirectUris: linesToList(draft.value.redirectUris),
      postLogoutRedirectUris: linesToList(draft.value.postLogoutRedirectUris),
      allowedScopes: draft.value.allowedScopes,
      enabled: draft.value.enabled
    })
    notify.success('App updated')
  } catch (err) {
    if (isConflict(err)) conflict.value = true
    else {
      const info = describeError(err)
      apply(info)
      if (Object.keys(info.fieldErrors).length === 0) notify.error(err)
    }
  } finally {
    saving.value = false
  }
}

async function rotate() {
  rotating.value = true
  try {
    const result = await rpc.call('ssoClients.rotateSecret', { id: id.value })
    client.value = result.client
    rotateOpen.value = false
    rotated.value = result
  } catch (err) {
    notify.error(err)
  } finally {
    rotating.value = false
  }
}

async function remove() {
  deleting.value = true
  try {
    await rpc.call('ssoClients.delete', { id: id.value })
    notify.success('App removed')
    deleteOpen.value = false
    await router.push('/sso-clients')
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <PageShell id="sso-client-detail" :title="client?.name ?? 'App'">
    <template #actions>
      <UButton
        label="All apps"
        to="/sso-clients"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
      <UButton
        v-if="client && canManage"
        label="Remove"
        icon="i-lucide-trash"
        color="error"
        variant="subtle"
        @click="deleteOpen = true"
      />
    </template>

    <DataRegion
      label="app"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      @retry="refresh()"
    >
      <template #skeleton>
        <div class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
          <SkeletonForm :sections="[4, 4]" />
        </div>
      </template>

      <div v-if="client" class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
        <ConflictAlert v-if="conflict" what="app" @reload="reload" />
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />

        <UPageCard title="Credentials" variant="subtle">
          <div class="flex flex-col gap-4">
            <UFormField label="Client ID">
              <UInput
                :model-value="client.clientId"
                readonly
                class="w-full"
                :ui="{ base: 'font-mono text-xs' }"
              />
            </UFormField>
            <UFormField label="Type">
              <UInput :model-value="client.type === 'public' ? 'Browser or mobile app (PKCE only)' : 'Server-side app (has a secret)'" class="w-full" disabled />
            </UFormField>
            <UFormField label="Issuer" description="Point the app's OpenID Connect library here.">
              <UInput
                :model-value="origin"
                readonly
                class="w-full"
                :ui="{ base: 'font-mono text-xs' }"
              />
            </UFormField>
            <div v-if="client.type === 'confidential'" class="flex flex-wrap items-center gap-3">
              <p class="text-sm text-muted">
                Secret last changed {{ formatDate(client.secretRotatedAt ?? client.createdAt) }}.
              </p>
              <UButton
                v-if="canManage"
                label="Rotate secret"
                icon="i-lucide-refresh-cw"
                color="neutral"
                variant="outline"
                size="sm"
                @click="rotateOpen = true"
              />
            </div>
          </div>
        </UPageCard>

        <UPageCard title="Settings" variant="subtle">
          <form class="flex flex-col gap-4" @submit.prevent="save">
            <SsoClientFields
              v-model="draft"
              :errors="errors"
              :disabled="!canManage"
              :public-client="client.type === 'public'"
            />
            <div v-if="canManage" class="flex gap-2">
              <UButton
                type="submit"
                label="Save"
                :loading="saving"
                :disabled="!dirty"
              />
              <UButton
                label="Discard"
                color="neutral"
                variant="outline"
                :disabled="!dirty"
                @click="hydrate"
              />
            </div>
          </form>
        </UPageCard>
      </div>
    </DataRegion>

    <SsoSecretModal
      v-model:open="secretOpen"
      :client-id="rotated?.client.clientId ?? ''"
      :secret="rotated?.clientSecret ?? null"
    />

    <ConfirmModal
      v-model:open="rotateOpen"
      title="Rotate secret"
      :description="client?.name"
      confirm-label="Rotate"
      color="warning"
      :loading="rotating"
      @confirm="rotate"
    >
      <p class="text-sm text-muted">
        The current secret stops working at once. Update the app with the new secret straight away.
      </p>
    </ConfirmModal>

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Remove app"
      :description="client?.name"
      confirm-label="Remove"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        The app can no longer sign anyone in or renew its tokens. Access tokens it already holds keep working until they expire. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
