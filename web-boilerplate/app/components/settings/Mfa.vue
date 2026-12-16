<script setup lang="ts">
import { MFA_CONTEXTS, type MfaContext, type MfaMethod } from '#shared/types/identity-spec'
import type { Settings } from '#shared/types/api'

const props = defineProps<{ settings: Settings, canEdit: boolean }>()
const emit = defineEmits<{ saved: [settings: Settings] }>()

const rpc = useRpc()
const notify = useNotify()

const TITLES: Record<MfaContext, { title: string, hint: string }> = {
  login: { title: 'Signing in', hint: 'Anyone who has set up a method is always asked at sign-in. Turn on "Required" to make everyone set one up.' },
  sensitive: { title: 'Sensitive actions', hint: 'Transactions, cash-outs, changing your password or account details, and other important actions.' }
}

function build() {
  const mfa = props.settings.security.mfa
  return {
    contexts: Object.fromEntries(MFA_CONTEXTS.map(context => [context, {
      required: mfa.contexts[context].required,
      allowedMethods: mergeAuthenticators(mfa.contexts[context].allowedMethods as MfaMethod[])
    }])) as Record<MfaContext, { required: boolean, allowedMethods: MfaMethod[] }>,
    rememberDeviceDays: mfa.rememberDeviceDays
  }
}

const draft = ref(build())
const saving = ref(false)

watch(() => props.settings, () => {
  draft.value = build()
})

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(build()))
const invalid = computed(() => MFA_CONTEXTS.some(context => draft.value.contexts[context].allowedMethods.length === 0))

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const contexts = Object.fromEntries(MFA_CONTEXTS.map(context => [context, {
      ...draft.value.contexts[context],
      allowedMethods: splitAuthenticators(draft.value.contexts[context].allowedMethods)
    }])) as typeof draft.value.contexts
    const next = await rpc.call('settings.update', { security: { mfa: { ...draft.value, contexts } } })
    emit('saved', next)
    notify.success('Two-step verification policy saved')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-4 sm:gap-6" @submit.prevent="save">
    <section v-for="context in MFA_CONTEXTS" :key="context" class="rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6">
      <div class="flex flex-col gap-3 border-b border-default pb-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div class="min-w-0">
          <h3 class="font-semibold text-highlighted">
            {{ TITLES[context].title }}
          </h3>
          <p class="mt-1 text-sm text-muted">
            {{ TITLES[context].hint }}
          </p>
        </div>
        <USwitch
          v-model="draft.contexts[context].required"
          label="Required"
          :aria-label="`Required for ${TITLES[context].title.toLowerCase()}`"
          class="shrink-0"
          :disabled="!canEdit"
        />
      </div>
      <MethodOrderEditor
        v-model="draft.contexts[context].allowedMethods"
        class="mt-4"
        label="Allowed methods"
        description="People can use only these, tried from top to bottom. Anyone can set their own order in their profile."
        :candidates="[...LISTED_METHODS]"
        :disabled="!canEdit"
      />
      <p v-if="draft.contexts[context].allowedMethods.length === 0" class="mt-3 text-xs text-error" role="alert">
        Allow at least one method.
      </p>
    </section>

    <section class="rounded-lg bg-elevated/50 p-4 ring ring-default sm:p-6">
      <UFormField
        label="Remember trusted devices"
        description="How many days people can skip the code on a device they trust. 0 turns this off."
        :ui="{ container: 'mt-3' }"
      >
        <div class="flex items-center gap-2">
          <UInputNumber
            v-model="draft.rememberDeviceDays"
            :min="0"
            :max="90"
            :disabled="!canEdit"
            class="w-36"
          />
          <span class="text-sm text-muted">days</span>
        </div>
      </UFormField>
    </section>

    <div v-if="canEdit" class="flex gap-2">
      <UButton
        type="submit"
        label="Save policy"
        :loading="saving"
        :disabled="!dirty || invalid"
      />
      <UButton
        label="Discard"
        color="neutral"
        variant="outline"
        :disabled="!dirty || saving"
        @click="draft = build()"
      />
    </div>
  </form>
</template>
