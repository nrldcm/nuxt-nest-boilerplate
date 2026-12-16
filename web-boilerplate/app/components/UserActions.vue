<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { User } from '#shared/types/api'

const props = defineProps<{
  user: User
}>()

const emit = defineEmits<{
  changed: []
  deleted: []
}>()

const rpc = useRpc()
const notify = useNotify()
const { can } = usePermissions()
const { me } = useAuth()

type Pending = 'suspend' | 'activate' | 'revoke' | 'delete' | 'unlock'
const pending = ref<Pending | null>(null)
const confirmOpen = computed({
  get: () => pending.value !== null,
  set: (value) => {
    if (!value) pending.value = null
  }
})
const resetOpen = ref(false)
const loading = ref(false)

const isSelf = computed(() => me.value?.id === props.user.id)

const items = computed<DropdownMenuItem[][]>(() => {
  const manage: DropdownMenuItem[] = []
  if (!isSelf.value && can('users:manage-status')) {
    manage.push(props.user.status === 'suspended' || props.user.status === 'pending'
      ? { label: 'Activate', icon: 'i-lucide-user-check', onSelect: () => (pending.value = 'activate') }
      : { label: 'Suspend', icon: 'i-lucide-user-x', onSelect: () => (pending.value = 'suspend') })
    if (props.user.locked) manage.push({ label: 'Unlock account', icon: 'i-lucide-lock-open', onSelect: () => (pending.value = 'unlock') })
    manage.push({ label: 'Revoke sessions', icon: 'i-lucide-log-out', onSelect: () => (pending.value = 'revoke') })
  }
  if (!isSelf.value && can('users:reset-password')) {
    manage.push({ label: 'Reset password', icon: 'i-lucide-key-round', onSelect: () => (resetOpen.value = true) })
  }
  const groups: DropdownMenuItem[][] = [[
    { label: 'Open', icon: 'i-lucide-eye', to: `/users/${props.user.id}` },
    { label: 'Copy ID', icon: 'i-lucide-copy', onSelect: () => navigator.clipboard?.writeText(props.user.id) }
  ]]
  if (manage.length) groups.push(manage)
  if (!isSelf.value && can('users:delete')) {
    groups.push([{ label: 'Delete', icon: 'i-lucide-trash', color: 'error', onSelect: () => (pending.value = 'delete') }])
  }
  return groups
})

const copy = computed(() => ({
  suspend: { title: 'Suspend user', text: 'They are signed out and cannot sign in until reactivated.', label: 'Suspend', color: 'warning' as const },
  activate: { title: 'Activate user', text: 'They will be able to sign in again.', label: 'Activate', color: 'primary' as const },
  revoke: { title: 'Revoke sessions', text: 'Every device this user is signed in on is signed out.', label: 'Revoke', color: 'warning' as const },
  unlock: { title: 'Unlock account', text: 'Clears the temporary lockout from failed sign-ins.', label: 'Unlock', color: 'primary' as const },
  delete: { title: 'Delete user', text: 'This cannot be undone. The email becomes available again.', label: 'Delete', color: 'error' as const }
}[pending.value ?? 'delete']))

async function confirm() {
  if (loading.value) return
  const action = pending.value
  if (!action) return
  loading.value = true
  try {
    if (action === 'suspend') await rpc.call('users.setStatus', { id: props.user.id, status: 'suspended' })
    if (action === 'activate') await rpc.call('users.setStatus', { id: props.user.id, status: 'active' })
    if (action === 'unlock') await rpc.call('users.unlock', { id: props.user.id })
    if (action === 'revoke') await rpc.call('users.revokeSessions', { id: props.user.id })
    if (action === 'delete') await rpc.call('users.delete', { id: props.user.id })
    notify.success(copy.value.title, props.user.email)
    pending.value = null
    if (action === 'delete') emit('deleted')
    else emit('changed')
  } catch (error) {
    notify.error(error)
    if (isConflict(error)) emit('changed')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }">
    <UButton
      icon="i-lucide-ellipsis-vertical"
      color="neutral"
      variant="ghost"
      aria-label="User actions"
    />
  </UDropdownMenu>

  <ConfirmModal
    v-model:open="confirmOpen"
    :title="copy.title"
    :description="`${user.email}`"
    :confirm-label="copy.label"
    :color="copy.color"
    :loading="loading"
    @confirm="confirm"
  >
    <p class="text-sm text-muted">
      {{ copy.text }}
    </p>
  </ConfirmModal>

  <ResetPasswordModal v-model:open="resetOpen" :user="user" />
</template>
