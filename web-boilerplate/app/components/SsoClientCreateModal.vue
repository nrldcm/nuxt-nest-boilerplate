<script setup lang="ts">
import type { SsoClientWithSecret } from '#shared/types/api'

const open = defineModel<boolean>('open', { default: false })

const emit = defineEmits<{
  created: [result: SsoClientWithSecret]
}>()

const rpc = useRpc()
const notify = useNotify()
const { fieldErrors, formError, apply, reset } = useFormErrors()

const type = ref<'confidential' | 'public'>('confidential')
const draft = ref<SsoClientDraft>(draftOf())
const loading = ref(false)
const errors = computed(() => errorsByField(fieldErrors.value))

const typeItems = [
  { label: 'Server-side app (has a secret)', value: 'confidential' },
  { label: 'Browser or mobile app (PKCE only)', value: 'public' }
]

watch(open, (value) => {
  if (value) {
    type.value = 'confidential'
    draft.value = draftOf()
    reset()
  }
})

async function submit() {
  loading.value = true
  reset()
  try {
    const postLogout = linesToList(draft.value.postLogoutRedirectUris)
    const result = await rpc.call('ssoClients.create', {
      name: draft.value.name.trim(),
      type: type.value,
      redirectUris: linesToList(draft.value.redirectUris),
      ...(postLogout.length ? { postLogoutRedirectUris: postLogout } : {}),
      allowedScopes: draft.value.allowedScopes,
      enabled: draft.value.enabled
    })
    notify.success('App registered', result.client.name)
    open.value = false
    emit('created', result)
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
  <UModal v-model:open="open" title="Register an app" description="Apps sign users in here and get sent back with their identity.">
    <template #body>
      <form id="sso-client-create" class="flex flex-col gap-4" @submit.prevent="submit">
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :description="formError"
        />
        <UFormField label="Type" required :error="errors.type">
          <USelect
            v-model="type"
            :items="typeItems"
            class="w-full"
          />
        </UFormField>
        <SsoClientFields v-model="draft" :errors="errors" :public-client="type === 'public'" />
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
          form="sso-client-create"
          label="Register app"
          :loading="loading"
        />
      </div>
    </template>
  </UModal>
</template>
