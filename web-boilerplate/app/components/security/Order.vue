<script setup lang="ts">
import { MFA_CONTEXTS, type MfaContext, type MfaMethod, type SecuritySettings } from '#shared/types/identity-spec'

const props = defineProps<{ settings: SecuritySettings }>()
const emit = defineEmits<{ changed: [] }>()

const rpc = useRpc()
const notify = useNotify()

const CONTEXT_LABELS: Record<MfaContext, { title: string, hint: string }> = {
  login: { title: 'Signing in', hint: 'Tried in this order when you sign in. The first one is the default.' },
  sensitive: { title: 'Sensitive actions', hint: 'Transactions, cash-outs, changing your password or account details, and other important actions.' }
}

const allowedIn = (context: MfaContext) => mergeAuthenticators(props.settings.allowed[context])
const available = computed(() => ({ ...props.settings.available, totp: props.settings.available.totp || props.settings.available.inapp }))

function candidates(context: MfaContext): MfaMethod[] {
  return LISTED_METHODS.filter(method => allowedIn(context).includes(method) && available.value[method])
}

function initial(): Record<MfaContext, MfaMethod[]> {
  return Object.fromEntries(MFA_CONTEXTS.map(context => [
    context,
    normalizeOrder(mergeAuthenticators(props.settings.preferences[context]), allowedIn(context), available.value)
  ])) as Record<MfaContext, MfaMethod[]>
}

/** Someone who saved no order of their own follows the organization's, even when it changes later. */
function followed(): Record<MfaContext, boolean> {
  return Object.fromEntries(MFA_CONTEXTS.map(context => [context, !props.settings.ownOrder[context]])) as Record<MfaContext, boolean>
}

function organizationOrder(context: MfaContext): MfaMethod[] {
  return normalizeOrder(allowedIn(context), allowedIn(context), available.value)
}

const draft = ref(initial())
const follows = ref(followed())
const saving = ref(false)

watch(() => props.settings, reset)

function edit(context: MfaContext, order: MfaMethod[]) {
  draft.value[context] = order
  follows.value[context] = order.length === 0
}

function followOrganization(context: MfaContext) {
  draft.value[context] = organizationOrder(context)
  follows.value[context] = true
}

/** Allowed by the organization, but this person has not set them up, so they cannot be in the list. */
function notSetUp(context: MfaContext): string {
  return allowedIn(context).filter(method => !available.value[method]).map(method => METHOD_LABELS[method]).join(', ')
}

/** The API keeps both authenticators, and refuses one that is not allowed or not set up. */
function toSave(context: MfaContext): MfaMethod[] {
  return splitAuthenticators(draft.value[context]).filter(method => props.settings.allowed[context].includes(method) && props.settings.available[method])
}

const changed = computed(() => MFA_CONTEXTS.filter(context =>
  follows.value[context] !== followed()[context] || (!follows.value[context] && !sameOrder(draft.value[context], initial()[context]))))
const dirty = computed(() => changed.value.length > 0)
const hasAny = computed(() => MFA_CONTEXTS.some(context => candidates(context).length > 0))

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    await rpc.call('auth.securitySettingsUpdate', {
      preferences: Object.fromEntries(changed.value.map(context => [context, follows.value[context] ? [] : toSave(context)]))
    })
    emit('changed')
    notify.success('Method order saved')
  } catch (error) {
    if (!isStepUpCancelled(error)) notify.error(error)
  } finally {
    saving.value = false
  }
}

function reset() {
  draft.value = initial()
  follows.value = followed()
}
</script>

<template>
  <UPageCard
    title="Method order"
    description="Choose which methods to use, and in what order, for each kind of check. If the first does not work, the next is offered."
    variant="subtle"
  >
    <UAlert
      v-if="!hasAny"
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      description="Add a verification method first. Then you can choose how it is used here."
    />
    <form v-else class="flex flex-col gap-6" @submit.prevent="save">
      <MethodOrderEditor
        v-for="context in MFA_CONTEXTS"
        :key="context"
        :model-value="draft[context]"
        :label="CONTEXT_LABELS[context].title"
        :description="CONTEXT_LABELS[context].hint"
        :candidates="candidates(context)"
        empty-text="Nothing chosen, so your organization's order is used."
        @update:model-value="edit(context, $event)"
      >
        <template #note>
          <p v-if="follows[context] && draft[context].length" class="mt-2 flex items-start gap-1.5 text-xs text-muted" :data-testid="`follows-${context}`">
            <UIcon name="i-lucide-building-2" class="mt-0.5 size-3.5 shrink-0" />
            <span>Following your organization's order.</span>
          </p>
          <UButton
            v-else-if="!follows[context]"
            label="Use my organization's order"
            icon="i-lucide-rotate-ccw"
            color="neutral"
            variant="link"
            size="xs"
            class="mt-1 px-0"
            :data-testid="`follow-${context}`"
            @click="followOrganization(context)"
          />
        </template>
      </MethodOrderEditor>
      <p v-if="notSetUp('login') || notSetUp('sensitive')" class="flex items-start gap-1.5 text-sm text-muted" data-testid="not-set-up">
        <UIcon name="i-lucide-circle-plus" class="mt-0.5 size-4 shrink-0" />
        <span>
          Not set up yet: {{ notSetUp('login') || notSetUp('sensitive') }}.
          <ULink to="/profile?tab=methods" class="text-primary underline">Set up in Sign-in methods</ULink>
        </span>
      </p>
      <div class="flex gap-2">
        <UButton
          type="submit"
          label="Save order"
          :loading="saving"
          :disabled="!dirty"
        />
        <UButton
          label="Discard changes"
          color="neutral"
          variant="outline"
          :disabled="!dirty || saving"
          @click="reset"
        />
      </div>
    </form>
  </UPageCard>
</template>
