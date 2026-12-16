<script setup lang="ts">
import type { AssignableRole } from '#shared/types/api'

definePageMeta({ permission: 'users:read' })

const route = useRoute()
const router = useRouter()
const rpc = useRpc()
const notify = useNotify()
const { can, canAny } = usePermissions()
const { me } = useAuth()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const id = computed(() => String(route.params.id))
const { data: user, error, refresh, loading, refreshing } = await useRpcData('users.get', () => ({ id: id.value }), { key: 'user', keepPrevious: false })
const canRoles = canAny(['users:create', 'users:assign-roles'])
const { data: roles, error: rolesError, loading: rolesLoading } = await useRpcData('users.assignableRoles', {}, { enabled: canRoles })
const skeletonSections = computed(() => can('users:assign-roles') ? [3, 1] : [3])
const rolesVisible = computed(() => can('users:assign-roles') && describeError(rolesError.value).status !== 403)

useSeoMeta({ title: () => user.value ? fullName(user.value) : 'User' })

const editable = ['email', 'firstName', 'lastName', 'department'] as const
const allowed = computed(() => allowedFields(me.value?.grants, 'users:update', editable))
const canEdit = computed(() => allowed.value.length > 0)

const form = reactive({ email: '', firstName: '', lastName: '', department: '' })
const roleIds = ref<string[]>([])
const conflict = ref(false)
const saving = ref(false)
const savingRoles = ref(false)

function hydrate() {
  if (!user.value) return
  form.email = user.value.email
  form.firstName = user.value.firstName
  form.lastName = user.value.lastName
  form.department = user.value.department ?? ''
  roleIds.value = user.value.roles.map(role => role.id)
}

watch(user, hydrate, { immediate: true })

const dirty = computed(() => !!user.value && (
  form.email !== user.value.email
  || form.firstName !== user.value.firstName
  || form.lastName !== user.value.lastName
  || form.department !== (user.value.department ?? '')
))

const rolesDirty = computed(() => {
  const current = new Set(user.value?.roles.map(r => r.id))
  return roleIds.value.length !== current.size || roleIds.value.some(rid => !current.has(rid))
})

const roleItems = computed(() => (roles.value ?? []).map((role: AssignableRole) => ({ label: `${role.name} (level ${role.level})`, value: role.id })))

async function reload() {
  conflict.value = false
  reset()
  await refresh()
  hydrate()
}

async function save() {
  if (saving.value) return
  if (!user.value) return
  saving.value = true
  reset()
  try {
    const changes: Record<string, string | null> = {}
    if (form.email !== user.value.email && allowed.value.includes('email')) changes.email = form.email.trim()
    if (form.firstName !== user.value.firstName && allowed.value.includes('firstName')) changes.firstName = form.firstName.trim()
    if (form.lastName !== user.value.lastName && allowed.value.includes('lastName')) changes.lastName = form.lastName.trim()
    if (form.department !== (user.value.department ?? '') && allowed.value.includes('department')) {
      changes.department = form.department.trim() || null
    }
    user.value = await rpc.call('users.update', { id: id.value, ...changes })
    notify.success('User updated')
  } catch (err) {
    if (isConflict(err)) {
      conflict.value = true
    } else {
      const info = describeError(err)
      apply(info)
      if (Object.keys(info.fieldErrors).length === 0) notify.error(err)
    }
  } finally {
    saving.value = false
  }
}

async function saveRoles() {
  if (savingRoles.value) return
  savingRoles.value = true
  try {
    user.value = await rpc.call('users.setRoles', { id: id.value, roleIds: roleIds.value })
    notify.success('Roles updated')
  } catch (err) {
    if (isConflict(err)) conflict.value = true
    else notify.error(err)
  } finally {
    savingRoles.value = false
  }
}
</script>

<template>
  <PageShell id="user-detail" :title="user ? fullName(user) : 'User'">
    <template #actions>
      <UButton
        label="All users"
        to="/users"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
      <UserActions
        v-if="user"
        :user="user"
        @changed="reload"
        @deleted="router.push('/users')"
      />
    </template>

    <DataRegion
      label="user"
      :loading="loading || rolesLoading"
      :refreshing="refreshing"
      :error="error"
      @retry="refresh()"
    >
      <template #skeleton>
        <div class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
          <SkeletonForm summary :sections="skeletonSections" />
        </div>
      </template>

      <div v-if="user" class="flex flex-col gap-4 sm:gap-6 w-full lg:max-w-3xl mx-auto">
        <ConflictAlert v-if="conflict" what="user" @reload="reload" />

        <UPageCard variant="subtle" :title="fullName(user)" :description="user.email">
          <div class="flex flex-wrap gap-2 items-center">
            <StatusBadge :value="user.status" kind="user" />
            <UBadge v-if="user.locked" color="warning" variant="subtle">
              locked
            </UBadge>
            <UBadge
              v-for="role in user.roles"
              :key="role.id"
              color="neutral"
              variant="outline"
            >
              {{ role.name }}
            </UBadge>
          </div>
          <dl class="grid sm:grid-cols-3 gap-3 text-sm">
            <div>
              <dt class="text-muted">
                Last sign-in
              </dt>
              <dd class="text-highlighted">
                {{ formatDateTime(user.lastLoginAt) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Created
              </dt>
              <dd class="text-highlighted">
                {{ formatDateTime(user.createdAt) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">
                Updated
              </dt>
              <dd class="text-highlighted">
                {{ formatDateTime(user.updatedAt) }}
              </dd>
            </div>
          </dl>
        </UPageCard>

        <UPageCard
          title="Profile"
          description="Fields you are allowed to change are editable."
          variant="subtle"
        >
          <form class="flex flex-col gap-4" @submit.prevent="save">
            <UAlert
              v-if="formError"
              color="error"
              variant="subtle"
              :description="formError"
            />
            <div class="grid sm:grid-cols-2 gap-4">
              <UFormField label="First name" :error="fieldErrors.firstName">
                <UInput v-model="form.firstName" class="w-full" :disabled="!allowed.includes('firstName')" />
              </UFormField>
              <UFormField label="Last name" :error="fieldErrors.lastName">
                <UInput v-model="form.lastName" class="w-full" :disabled="!allowed.includes('lastName')" />
              </UFormField>
            </div>
            <UFormField label="Email" :error="fieldErrors.email">
              <UInput
                v-model="form.email"
                type="email"
                class="w-full"
                :disabled="!allowed.includes('email')"
              />
            </UFormField>
            <UFormField label="Department" :error="fieldErrors.department">
              <UInput v-model="form.department" class="w-full" :disabled="!allowed.includes('department')" />
            </UFormField>
            <div class="flex gap-2">
              <UButton
                type="submit"
                label="Save changes"
                :loading="saving"
                :disabled="!canEdit || !dirty"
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

        <UPageCard
          v-if="rolesVisible"
          title="Roles"
          description="You can only assign roles below your own level."
          variant="subtle"
        >
          <div class="flex flex-col gap-4">
            <USelectMenu
              v-model="roleIds"
              :items="roleItems"
              value-key="value"
              multiple
              class="w-full"
              placeholder="Select roles"
            />
            <UButton
              label="Save roles"
              class="w-fit"
              :loading="savingRoles"
              :disabled="!rolesDirty"
              @click="saveRoles"
            />
          </div>
        </UPageCard>

        <SessionsPanel
          :key="user.id"
          :user-id="me?.id === user.id ? undefined : user.id"
          :can-end="can('users:revoke-sessions')"
        />
      </div>
    </DataRegion>
  </PageShell>
</template>
