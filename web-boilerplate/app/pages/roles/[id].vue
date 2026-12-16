<script setup lang="ts">
definePageMeta({ permission: 'roles:read' })

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const id = computed(() => String(route.params.id))
const { data: role, error, refresh, loading, refreshing } = await useRpcData('roles.get', () => ({ id: id.value }), { key: 'role', keepPrevious: false })
const canPermissions = can('permissions:read')
const { data: permissions, loading: permissionsLoading } = await useRpcData('permissions.list', {}, { enabled: canPermissions })

useSeoMeta({ title: () => role.value?.name ?? 'Role' })

const form = reactive({ description: '', level: 100 })
const rows = ref<GrantRow[]>([])
const rowErrors = ref<Record<number, string>>({})
const conflict = ref(false)
const savingDetails = ref(false)
const savingGrants = ref(false)
const deleteOpen = ref(false)
const deleting = ref(false)

const readonly = computed(() => !role.value || role.value.isSystem)
const canUpdate = computed(() => can('roles:update') && !readonly.value)

function hydrate() {
  if (!role.value) return
  form.description = role.value.description ?? ''
  form.level = role.value.level
  rows.value = rowsFromGrants(role.value.grants)
  rowErrors.value = {}
}

watch(role, hydrate, { immediate: true })

const detailsDirty = computed(() => !!role.value && (form.description !== (role.value.description ?? '') || form.level !== role.value.level))

async function reload() {
  conflict.value = false
  reset()
  await refresh()
  hydrate()
}

async function saveDetails() {
  if (savingDetails.value) return
  if (!role.value) return
  savingDetails.value = true
  reset()
  try {
    role.value = await rpc.call('roles.update', {
      id: id.value,
      description: form.description.trim() || null,
      level: Number(form.level)
    })
    notify.success('Role updated')
  } catch (err) {
    if (isConflict(err)) conflict.value = true
    else {
      const info = describeError(err)
      apply(info)
      if (Object.keys(info.fieldErrors).length === 0) notify.error(err)
    }
  } finally {
    savingDetails.value = false
  }
}

async function saveGrants() {
  if (savingGrants.value) return
  const result = grantsFromRows(rows.value)
  if (!result.ok) {
    rowErrors.value = result.errors
    return
  }
  rowErrors.value = {}
  savingGrants.value = true
  try {
    role.value = await rpc.call('roles.updateGrants', { id: id.value, grants: result.grants })
    notify.success('Grants saved')
  } catch (err) {
    if (isConflict(err)) {
      conflict.value = true
      return
    }
    const info = describeError(err)
    const errors: Record<number, string> = {}
    for (const [path, message] of Object.entries(info.fieldErrors)) {
      const match = /^grants\.(\d+)/.exec(path)
      if (match) errors[Number(match[1])] = message
    }
    if (Object.keys(errors).length) rowErrors.value = errors
    else notify.error(err)
    if (info.message && Object.keys(errors).length === 0) formError.value = info.message
  } finally {
    savingGrants.value = false
  }
}

async function remove() {
  if (deleting.value) return
  deleting.value = true
  try {
    await rpc.call('roles.delete', { id: id.value })
    notify.success('Role deleted')
    deleteOpen.value = false
    await router.push('/roles')
  } catch (err) {
    notify.error(err)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <PageShell id="role-detail" :title="role?.name ?? 'Role'">
    <template #actions>
      <UButton
        label="All roles"
        to="/roles"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
      <UButton
        v-if="role && !role.isSystem && can('roles:delete')"
        label="Delete"
        icon="i-lucide-trash"
        color="error"
        variant="subtle"
        @click="deleteOpen = true"
      />
    </template>

    <DataRegion
      label="role"
      :loading="loading || permissionsLoading"
      :refreshing="refreshing"
      :error="error"
      @retry="refresh()"
    >
      <template #skeleton>
        <div class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
          <SkeletonForm :sections="[3, 3]" />
        </div>
      </template>

      <div v-if="role" class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
        <ConflictAlert v-if="conflict" what="role" @reload="reload" />
        <UAlert
          v-if="role.isSystem"
          color="info"
          variant="subtle"
          icon="i-lucide-lock"
          title="Built-in role"
          description="Built-in roles are immutable. Create a custom role to change permissions."
        />
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />

        <UPageCard title="Details" variant="subtle">
          <form class="flex flex-col gap-4" @submit.prevent="saveDetails">
            <UFormField label="Name">
              <UInput :model-value="role.name" class="w-full" disabled />
            </UFormField>
            <UFormField label="Description" :error="fieldErrors.description">
              <UInput v-model="form.description" class="w-full" :disabled="!canUpdate" />
            </UFormField>
            <UFormField label="Level" :error="fieldErrors.level" description="Must be below your own level">
              <UInputNumber
                v-model="form.level"
                :min="1"
                :max="999"
                class="w-full"
                :disabled="!canUpdate"
              />
            </UFormField>
            <UButton
              v-if="canUpdate"
              type="submit"
              label="Save details"
              class="w-fit"
              :loading="savingDetails"
              :disabled="!detailsDirty"
            />
          </form>
        </UPageCard>

        <UPageCard
          title="Grants"
          description="What people with this role can do. A limit makes a permission count only for some records, times or places."
          variant="subtle"
        >
          <div class="flex flex-col gap-4">
            <UAlert
              v-if="!canPermissions"
              color="neutral"
              variant="subtle"
              description="You need the permissions:read permission to edit grants."
            />
            <GrantsEditor
              v-model="rows"
              :permissions="permissions ?? []"
              :errors="rowErrors"
              :disabled="!canUpdate || !canPermissions"
            />
            <div v-if="canUpdate && canPermissions" class="flex gap-2">
              <UButton
                label="Save grants"
                :loading="savingGrants"
                @click="saveGrants"
              />
              <UButton
                label="Discard"
                color="neutral"
                variant="outline"
                @click="hydrate"
              />
            </div>
          </div>
        </UPageCard>
      </div>
    </DataRegion>

    <ConfirmModal
      v-model:open="deleteOpen"
      title="Delete role"
      :description="role?.name"
      confirm-label="Delete"
      color="error"
      :loading="deleting"
      @confirm="remove"
    >
      <p class="text-sm text-muted">
        Users holding this role lose its permissions. This cannot be undone.
      </p>
    </ConfirmModal>
  </PageShell>
</template>
