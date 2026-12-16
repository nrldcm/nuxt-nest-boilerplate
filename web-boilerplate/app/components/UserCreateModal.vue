<script setup lang="ts">
import type { AssignableRole } from '#shared/types/api'

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  created: [id: string]
}>()

const rpc = useRpc()
const notify = useNotify()
const { canAny } = usePermissions()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const blank = () => ({
  email: '',
  password: '',
  firstName: '',
  lastName: '',
  department: '',
  status: 'active' as 'active' | 'pending',
  roleIds: [] as string[]
})

const state = reactive(blank())
const loading = ref(false)
const canRoles = canAny(['users:create', 'users:assign-roles'])

const roles = ref<AssignableRole[]>([])
const rolesDenied = ref(false)

const roleItems = computed(() => roles.value.map(role => ({ label: `${role.name} (level ${role.level})`, value: role.id })))

watch(open, async (value) => {
  if (!value) return
  Object.assign(state, blank())
  reset()
  if (canRoles && roles.value.length === 0) {
    roles.value = await rpc.call('users.assignableRoles').catch((error) => {
      if (describeError(error).status === 403) rolesDenied.value = true
      return []
    })
  }
})

async function submit() {
  if (loading.value) return
  loading.value = true
  reset()
  try {
    const user = await rpc.call('users.create', {
      email: state.email.trim(),
      password: state.password,
      firstName: state.firstName.trim(),
      lastName: state.lastName.trim(),
      ...(state.department.trim() ? { department: state.department.trim() } : {}),
      status: state.status,
      ...(state.roleIds.length ? { roleIds: state.roleIds } : {})
    })
    notify.success('User created', user.email)
    open.value = false
    emit('created', user.id)
  } catch (error) {
    const info = describeError(error)
    apply(info)
    if (Object.keys(info.fieldErrors).length === 0) notify.error(error)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="New user" description="The user can sign in immediately when active.">
    <template #body>
      <form id="user-create" class="flex flex-col gap-4" @submit.prevent="submit">
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />
        <div class="grid grid-cols-2 gap-4">
          <UFormField label="First name" required :error="fieldErrors.firstName">
            <UInput v-model="state.firstName" class="w-full" autocomplete="off" />
          </UFormField>
          <UFormField label="Last name" required :error="fieldErrors.lastName">
            <UInput v-model="state.lastName" class="w-full" autocomplete="off" />
          </UFormField>
        </div>
        <UFormField label="Email" required :error="fieldErrors.email">
          <UInput
            v-model="state.email"
            type="email"
            class="w-full"
            autocomplete="off"
          />
        </UFormField>
        <UFormField
          label="Initial password"
          required
          :error="fieldErrors.password"
          hint="12-128 characters, mixed case, a digit and a symbol"
        >
          <PasswordInput
            v-model="state.password"
            class="w-full"
            autocomplete="new-password"
          />
        </UFormField>
        <div class="grid grid-cols-2 gap-4">
          <UFormField label="Department" :error="fieldErrors.department">
            <UInput v-model="state.department" class="w-full" placeholder="engineering" />
          </UFormField>
          <UFormField label="Status" :error="fieldErrors.status">
            <USelect
              v-model="state.status"
              :items="[{ label: 'Active', value: 'active' }, { label: 'Pending', value: 'pending' }]"
              class="w-full"
            />
          </UFormField>
        </div>
        <UFormField
          v-if="canRoles && !rolesDenied"
          label="Roles"
          :error="fieldErrors.roleIds"
          description="Defaults to the user role when empty"
        >
          <USelectMenu
            v-model="state.roleIds"
            :items="roleItems"
            value-key="value"
            multiple
            class="w-full"
            placeholder="Select roles"
          />
        </UFormField>
      </form>
    </template>

    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton
          label="Cancel"
          color="neutral"
          variant="outline"
          @click="open = false"
        />
        <UButton
          type="submit"
          form="user-create"
          label="Create user"
          :loading="loading"
        />
      </div>
    </template>
  </UModal>
</template>
