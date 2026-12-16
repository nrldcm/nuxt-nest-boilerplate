<script setup lang="ts">
const props = defineProps<{
  clientId: string
  secret: string | null
}>()

const open = defineModel<boolean>('open', { default: false })

const copied = ref<'id' | 'secret' | null>(null)

async function copy(which: 'id' | 'secret') {
  const value = which === 'id' ? props.clientId : props.secret
  if (!value) return
  await navigator.clipboard?.writeText(value)
  copied.value = which
}

watch(open, (value) => {
  if (!value) copied.value = null
})
</script>

<template>
  <UModal
    v-model:open="open"
    title="App credentials"
    :description="secret ? 'Copy the secret now. It is not shown again.' : 'Public apps sign in with PKCE and have no secret.'"
    :dismissible="false"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <UFormField label="Client ID">
          <UInput
            :model-value="clientId"
            readonly
            class="w-full"
            :ui="{ base: 'font-mono text-xs' }"
          >
            <template #trailing>
              <UButton
                :icon="copied === 'id' ? 'i-lucide-check' : 'i-lucide-copy'"
                color="neutral"
                variant="link"
                size="sm"
                aria-label="Copy client ID"
                @click="copy('id')"
              />
            </template>
          </UInput>
        </UFormField>
        <UFormField v-if="secret" label="Client secret">
          <UInput
            :model-value="secret"
            readonly
            class="w-full"
            :ui="{ base: 'font-mono text-xs' }"
          >
            <template #trailing>
              <UButton
                :icon="copied === 'secret' ? 'i-lucide-check' : 'i-lucide-copy'"
                color="neutral"
                variant="link"
                size="sm"
                aria-label="Copy client secret"
                @click="copy('secret')"
              />
            </template>
          </UInput>
        </UFormField>
        <UAlert
          v-if="secret"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          description="Keep the secret on the app's server only. Never put it in a browser or mobile app."
        />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end w-full">
        <UButton label="Done" @click="open = false" />
      </div>
    </template>
  </UModal>
</template>
