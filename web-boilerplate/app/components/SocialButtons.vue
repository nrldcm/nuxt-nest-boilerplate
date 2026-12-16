<script setup lang="ts">
import type { OAuthProvider } from '#shared/types/api'

const props = withDefaults(defineProps<{
  intent?: 'login' | 'link'
  redirect?: string
  exclude?: readonly OAuthProvider[]
  labelPrefix?: string
}>(), { intent: 'login', labelPrefix: 'Continue with' })

const emit = defineEmits<{ failed: [message: string] }>()

const rpc = useRpc()
const { enabled, message } = useSystemStatus()
const { data, loading } = await useRpcData('auth.oauthProviders', {}, { key: 'oauth-providers' })
const showSkeleton = useSkeletonGate(loading)

const PROVIDERS: Record<OAuthProvider, { label: string, icon: string }> = {
  google: { label: 'Google', icon: 'i-simple-icons-google' },
  facebook: { label: 'Facebook', icon: 'i-simple-icons-facebook' }
}

const providers = computed(() => (data.value?.providers ?? []).filter(provider => !props.exclude?.includes(provider)))
const live = computed(() => providers.value.filter(provider => enabled(`auth.social.${provider}`)))
const paused = computed(() => providers.value.filter(provider => !enabled(`auth.social.${provider}`)))
const starting = ref<OAuthProvider | null>(null)

async function start(provider: OAuthProvider) {
  starting.value = provider
  try {
    const { authorizationUrl } = await rpc.call('auth.oauthStart', {
      provider,
      intent: props.intent,
      ...(props.redirect ? { redirect: props.redirect } : {})
    })
    if (!authorizationUrl.startsWith('https://')) throw new Error('invalid url')
    window.location.assign(authorizationUrl)
  } catch (error) {
    starting.value = null
    if (isStepUpRequired(error)) return
    emit('failed', describeError(error).message)
  }
}
</script>

<template>
  <div v-if="showSkeleton" aria-hidden="true" class="flex flex-col gap-2">
    <SkeletonBlock v-for="n in 2" :key="n" class="h-8 w-full" />
  </div>
  <div v-else-if="providers.length" class="flex flex-col gap-2">
    <UButton
      v-for="provider in live"
      :key="provider"
      :label="`${labelPrefix} ${PROVIDERS[provider].label}`"
      :icon="PROVIDERS[provider].icon"
      color="neutral"
      variant="outline"
      block
      :loading="starting === provider"
      :disabled="starting !== null"
      @click="start(provider)"
    />
    <p v-for="provider in paused" :key="provider" class="text-center text-xs text-muted">
      {{ message(`auth.social.${provider}`) ?? `${PROVIDERS[provider].label} sign-in is temporarily unavailable.` }}
    </p>
  </div>
</template>
