<script setup lang="ts">
import type { LinkedIdentity } from '#shared/types/api'

const rpc = useRpc()
const notify = useNotify()
const route = useRoute()

const { data, error, refresh, loading, refreshing } = await useRpcData('auth.identities', {}, { key: 'identities' })

const unlinking = ref<LinkedIdentity | null>(null)
const open = computed({
  get: () => unlinking.value !== null,
  set: (value: boolean) => {
    if (!value) unlinking.value = null
  }
})
const busy = ref(false)
const problem = ref('')

const NAMES = { google: 'Google', facebook: 'Facebook' } as const
const linked = computed(() => (data.value ?? []).map(identity => identity.provider))

onMounted(() => {
  if (typeof route.query.linked === 'string') notify.success(`${NAMES[route.query.linked as keyof typeof NAMES] ?? 'Account'} linked`)
})

async function unlink() {
  if (busy.value) return
  if (!unlinking.value) return
  busy.value = true
  problem.value = ''
  try {
    await rpc.call('auth.identityUnlink', { id: unlinking.value.id })
    unlinking.value = null
    await refresh()
    notify.success('Account unlinked')
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    unlinking.value = null
    problem.value = info.status === 409 || info.status === 400
      ? 'You cannot unlink this account because it is your only way to sign in. Set a password or link another account first.'
      : info.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UPageCard
    title="Linked accounts"
    description="Sign in with Google or Facebook as well as your password."
    variant="subtle"
  >
    <UAlert
      v-if="problem"
      color="warning"
      variant="subtle"
      icon="i-lucide-triangle-alert"
      :description="problem"
      role="alert"
    />
    <DataRegion
      label="linked accounts"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.length"
      empty-icon="i-lucide-link"
      empty-title="No accounts are linked yet"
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

      <ul class="flex flex-col divide-y divide-default">
        <li v-for="identity in data" :key="identity.id" class="flex items-center gap-3 py-3">
          <UIcon :name="`i-simple-icons-${identity.provider}`" class="size-5 shrink-0" />
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-highlighted">
              {{ NAMES[identity.provider] }}
            </p>
            <p class="truncate text-xs text-muted">
              {{ identity.email ?? 'No email shared' }}
              <template v-if="identity.lastUsedAt">
                · Last used {{ relativeTime(identity.lastUsedAt) }}
              </template>
            </p>
          </div>
          <UButton
            label="Unlink"
            color="error"
            variant="subtle"
            size="sm"
            @click="unlinking = identity"
          />
        </li>
      </ul>
    </DataRegion>
    <SocialButtons
      intent="link"
      redirect="/profile?tab=social"
      :exclude="linked"
      label-prefix="Link"
      @failed="problem = $event"
    />

    <ConfirmModal
      v-model:open="open"
      :title="`Unlink ${unlinking ? NAMES[unlinking.provider] : ''}?`"
      confirm-label="Unlink"
      color="error"
      :loading="busy"
      @confirm="unlink"
    >
      <p class="text-sm text-muted">
        You will no longer be able to sign in with this account. You will be asked to confirm it is you first.
      </p>
    </ConfirmModal>
  </UPageCard>
</template>
