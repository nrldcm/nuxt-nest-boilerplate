<script setup lang="ts">
import type { User } from '#shared/types/api'

definePageMeta({ permission: 'users:approve' })
useSeoMeta({ title: 'Sign-up approvals' })

const rpc = useRpc()
const notify = useNotify()

const page = ref(1)
const limit = 10
const input = computed(() => ({ page: page.value, limit, status: 'pending' as const, sort: 'createdAt' as const, order: 'asc' as const }))
const { data, error, refresh, loading, refreshing } = await useRpcData('users.list', input, { key: 'pending-users' })
const { data: roles, error: rolesError, loading: rolesLoading } = await useRpcData('users.assignableRoles', {}, { key: 'assignable-roles' })

const roleItems = computed(() => (roles.value ?? []).map(role => ({ label: `${role.name} (level ${role.level})`, value: role.id })))

const target = ref<User | null>(null)
const mode = ref<'approve' | 'reject' | null>(null)
const roleIds = ref<string[]>([])
const department = ref('')
const reason = ref('')
const busy = ref(false)
const problem = ref('')

const open = computed({
  get: () => mode.value !== null,
  set: (value: boolean) => {
    if (!value) mode.value = null
  }
})

function begin(user: User, next: 'approve' | 'reject') {
  target.value = user
  mode.value = next
  roleIds.value = []
  department.value = user.department ?? ''
  reason.value = ''
  problem.value = ''
}

async function submit() {
  if (busy.value) return
  if (!target.value || !mode.value) return
  busy.value = true
  problem.value = ''
  try {
    if (mode.value === 'approve') {
      await rpc.call('users.approve', {
        id: target.value.id,
        roleIds: roleIds.value,
        ...(department.value.trim() ? { department: department.value.trim() } : {})
      })
      notify.success('Account approved', `${target.value.email} can sign in now.`)
    } else {
      await rpc.call('users.reject', { id: target.value.id, ...(reason.value.trim() ? { reason: reason.value.trim() } : {}) })
      notify.success('Request rejected', `${target.value.email} was told.`)
    }
    mode.value = null
    if ((data.value?.items.length ?? 0) <= 1 && page.value > 1) page.value -= 1
    await refresh()
  } catch (error) {
    const info = describeError(error)
    problem.value = info.status === 409
      ? (mode.value === 'approve' ? 'This person has not confirmed their email yet, or was already handled.' : 'This request was already handled.')
      : info.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <PageShell id="approvals" title="Sign-up approvals">
    <p class="text-sm text-muted">
      People who signed up themselves. Approve them with a role, or reject the request.
    </p>

    <DataRegion
      label="sign-up requests"
      :loading="loading"
      :refreshing="refreshing"
      :error="error"
      :empty="!data?.items.length"
      empty-icon="i-lucide-user-check"
      empty-title="No one is waiting"
      empty-text="New sign-ups will show up here once they confirm their email."
      @retry="refresh()"
    >
      <template #skeleton>
        <SkeletonList :rows="4" leading="avatar" trailing="buttons" />
      </template>

      <ul class="flex flex-col divide-y divide-default rounded-lg ring ring-default">
        <li v-for="user in data?.items" :key="user.id" class="flex flex-wrap items-center gap-3 p-3">
          <UAvatar :text="initials(user)" size="md" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-highlighted">
              {{ fullName(user) }}
            </p>
            <p class="truncate text-xs text-muted">
              {{ user.email }} · requested <time :datetime="user.createdAt" :title="exactTime(user.createdAt)">{{ relativeTime(user.createdAt) }}</time>
            </p>
          </div>
          <div class="flex gap-2">
            <UButton
              label="Approve"
              icon="i-lucide-check"
              size="sm"
              @click="begin(user, 'approve')"
            />
            <UButton
              label="Reject"
              icon="i-lucide-x"
              color="error"
              variant="subtle"
              size="sm"
              @click="begin(user, 'reject')"
            />
          </div>
        </li>
      </ul>

      <PaginationBar
        :page="page"
        :limit="limit"
        :total="data?.total ?? 0"
        @update:page="page = $event"
      />
    </DataRegion>

    <UModal
      v-model:open="open"
      :title="mode === 'approve' ? 'Approve this account' : 'Reject this request'"
      :description="target ? `${fullName(target)} (${target.email})` : undefined"
    >
      <template #body>
        <form id="approval-form" class="flex flex-col gap-4" @submit.prevent="submit">
          <UAlert
            v-if="problem"
            color="error"
            variant="subtle"
            icon="i-lucide-circle-x"
            :description="problem"
            role="alert"
          />
          <template v-if="mode === 'approve'">
            <UAlert
              v-if="rolesError"
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              description="Roles could not be loaded. Close this window and try again."
            />
            <UFormField label="Roles" required help="Pick at least one. You can only give roles below your own level.">
              <USelectMenu
                v-model="roleIds"
                :items="roleItems"
                :loading="rolesLoading"
                value-key="value"
                multiple
                placeholder="Choose roles"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Department" hint="Optional">
              <UInput v-model="department" class="w-full" placeholder="engineering" />
            </UFormField>
          </template>
          <UFormField
            v-else
            label="Reason"
            hint="Optional, included in the email"
            help="Explain briefly. The person will read this."
          >
            <UTextarea
              v-model="reason"
              :rows="3"
              :maxlength="500"
              class="w-full"
              autofocus
            />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            label="Cancel"
            color="neutral"
            variant="outline"
            :disabled="busy"
            @click="open = false"
          />
          <UButton
            type="submit"
            form="approval-form"
            :label="mode === 'approve' ? 'Approve account' : 'Reject request'"
            :color="mode === 'approve' ? 'primary' : 'error'"
            :loading="busy"
            :disabled="mode === 'approve' && roleIds.length === 0"
          />
        </div>
      </template>
    </UModal>
  </PageShell>
</template>
