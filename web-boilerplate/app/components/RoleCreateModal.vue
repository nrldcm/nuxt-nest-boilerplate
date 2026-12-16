<script setup lang="ts">
const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  created: [id: string]
}>()

const rpc = useRpc()
const notify = useNotify()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const state = reactive({ name: '', description: '', level: 100 })
const loading = ref(false)

watch(open, (value) => {
  if (value) {
    Object.assign(state, { name: '', description: '', level: 100 })
    reset()
  }
})

async function submit() {
  if (loading.value) return
  loading.value = true
  reset()
  try {
    const role = await rpc.call('roles.create', {
      name: state.name.trim(),
      ...(state.description.trim() ? { description: state.description.trim() } : {}),
      level: Number(state.level)
    })
    notify.success('Role created', role.name)
    open.value = false
    emit('created', role.id)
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
  <UModal v-model:open="open" title="New role" description="Add grants after creating the role.">
    <template #body>
      <form id="role-create" class="flex flex-col gap-4" @submit.prevent="submit">
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />
        <UFormField
          label="Name"
          required
          :error="fieldErrors.name"
          hint="lower-case letters, digits, dashes, underscores"
        >
          <UInput v-model="state.name" class="w-full" autocomplete="off" />
        </UFormField>
        <UFormField label="Description" :error="fieldErrors.description">
          <UInput v-model="state.description" class="w-full" />
        </UFormField>
        <UFormField
          label="Level"
          required
          :error="fieldErrors.level"
          description="Higher levels manage lower ones. Must be below your own."
        >
          <UInputNumber
            v-model="state.level"
            :min="1"
            :max="999"
            class="w-full"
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
          form="role-create"
          label="Create role"
          :loading="loading"
        />
      </div>
    </template>
  </UModal>
</template>
