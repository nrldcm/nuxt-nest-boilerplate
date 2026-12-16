<script setup lang="ts">
definePageMeta({ permission: 'policies:read' })

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()

const id = computed(() => String(route.params.id))
const { data: policy, error, refresh, loading, refreshing } = await useRpcData('policies.get', () => ({ id: id.value }), { key: 'policy', keepPrevious: false })

useSeoMeta({ title: () => policy.value?.name ?? 'Policy' })

const conflict = ref(false)
const formKey = ref(0)
const deleteOpen = ref(false)
const deleting = ref(false)

const readonly = computed(() => !policy.value || policy.value.isSystem || !can('policies:update'))

async function reload() {
  conflict.value = false
  await refresh()
  formKey.value += 1
}

async function remove() {
  if (deleting.value) return
  deleting.value = true
  try {
    await rpc.call('policies.delete', { id: id.value })
    notify.success('Policy deleted')
    deleteOpen.value = false
    await router.push('/policies')
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <PageShell id="policy-detail" :title="policy?.name ?? 'Policy'">
    <template #actions>
      <UButton
        label="All policies"
        to="/policies"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
      <UButton
        v-if="policy && !policy.isSystem && can('policies:delete')"
        label="Delete"
        icon="i-lucide-trash"
        color="error"
        variant="subtle"
        @click="deleteOpen = true"
      />
    </template>

    <DataRegion
      label="policy"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      @retry="refresh()"
    >
      <template #skeleton>
        <div class="flex flex-col gap-4 w-full lg:max-w-3xl mx-auto">
          <SkeletonForm :sections="[6]" />
        </div>
      </template>

      <div v-if="policy" class="flex flex-col gap-4 w-full lg:max-w-3xl mx-auto">
        <ConflictAlert v-if="conflict" what="policy" @reload="reload" />
        <UAlert
          v-if="policy.isSystem"
          color="info"
          variant="subtle"
          icon="i-lucide-lock"
          title="Built-in policy"
          description="Built-in policies are immutable."
        />
        <UPageCard variant="subtle">
          <PolicyForm
            :key="formKey"
            :policy="policy"
            :readonly="readonly"
            @saved="(saved) => (policy = saved)"
            @conflict="conflict = true"
          />
        </UPageCard>
      </div>
    </DataRegion>

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Delete policy"
      :description="policy?.name"
      confirm-label="Delete"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        The policy stops applying immediately. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
