<script setup lang="ts">
const draft = defineModel<SsoClientDraft>({ required: true })

defineProps<{
  errors: Record<string, string>
  disabled?: boolean
  publicClient?: boolean
}>()
</script>

<template>
  <div class="flex flex-col gap-4">
    <UFormField label="Name" required :error="errors.name">
      <UInput
        v-model="draft.name"
        class="w-full"
        autocomplete="off"
        :disabled="disabled"
      />
    </UFormField>
    <UFormField
      label="Redirect URIs"
      required
      :error="errors.redirectUris"
      :description="publicClient
        ? 'One per line. https, http on 127.0.0.1 or localhost, or an app scheme like com.example.app:/callback.'
        : 'One per line. https, or http on 127.0.0.1 or localhost. Must match exactly.'"
    >
      <UTextarea
        v-model="draft.redirectUris"
        :rows="3"
        autoresize
        class="w-full"
        :ui="{ base: 'font-mono text-xs' }"
        placeholder="https://app.example.com/callback"
        :disabled="disabled"
      />
    </UFormField>
    <UFormField
      label="Sign-out redirect URIs"
      :error="errors.postLogoutRedirectUris"
      description="One per line. Where the app may send users after they sign out."
    >
      <UTextarea
        v-model="draft.postLogoutRedirectUris"
        :rows="2"
        autoresize
        class="w-full"
        :ui="{ base: 'font-mono text-xs' }"
        placeholder="https://app.example.com/"
        :disabled="disabled"
      />
    </UFormField>
    <UFormField
      label="Allowed scopes"
      required
      :error="errors.allowedScopes"
      description="The most the app may ask for."
    >
      <USelectMenu
        v-model="draft.allowedScopes"
        :items="SSO_SCOPE_OPTIONS"
        value-key="value"
        multiple
        class="w-full"
        :search-input="false"
        :disabled="disabled"
      />
    </UFormField>
    <UFormField label="Enabled" description="A disabled app cannot sign anyone in.">
      <USwitch v-model="draft.enabled" :disabled="disabled" />
    </UFormField>
  </div>
</template>
