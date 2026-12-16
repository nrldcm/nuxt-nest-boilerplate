<script setup lang="ts">
import type { User } from '#shared/types/api'

const open = defineModel<boolean>('open', { default: false })

const props = defineProps<{
  user: User
}>()

const rpc = useRpc()
const notify = useNotify()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const password = ref('')
const loading = ref(false)

watch(open, (value) => {
  if (value) {
    password.value = ''
    reset()
  }
})

async function submit() {
  if (loading.value) return
  loading.value = true
  reset()
  try {
    await rpc.call('users.resetPassword', { id: props.user.id, newPassword: password.value })
    notify.success('Password reset', `${props.user.email} must sign in again.`)
    open.value = false
  } catch (error) {
    if (isStepUpCancelled(error)) return
    const info = describeError(error)
    apply(info)
    if (Object.keys(info.fieldErrors).length === 0) notify.error(error)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" title="Reset password" :description="`Set a new password for ${user.email}. Their sessions end immediately.`">
    <template #body>
      <form id="reset-password" class="flex flex-col gap-4" @submit.prevent="submit">
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />
        <UFormField label="New password" required :error="fieldErrors.newPassword">
          <PasswordInput
            v-model="password"
            class="w-full"
            autocomplete="new-password"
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
          form="reset-password"
          label="Reset password"
          color="warning"
          :loading="loading"
        />
      </div>
    </template>
  </UModal>
</template>
