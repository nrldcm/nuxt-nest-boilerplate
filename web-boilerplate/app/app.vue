<script setup lang="ts">
const colorMode = useColorMode()
const route = useRoute()
const { me } = useAuth()
const { status, blockedByApi, refresh } = useSystemStatus()

const color = computed(() => colorMode.value === 'dark' ? '#1b1718' : 'white')

useHead({
  meta: [
    { charset: 'utf-8' },
    { name: 'viewport', content: 'width=device-width, initial-scale=1' },
    { name: 'robots', content: 'noindex, nofollow' },
    { key: 'theme-color', name: 'theme-color', content: color }
  ],
  link: [
    { rel: 'icon', href: '/favicon.ico' }
  ],
  htmlAttrs: {
    lang: 'en'
  }
})

useSeoMeta({
  title: 'Console',
  description: 'Administration console'
})

if (!status.value) await refresh()
useStatusPolling()
useSessionHeartbeat()

const { signInUnknown } = useConnection()

const gate = computed(() => maintenanceGate({
  active: status.value?.maintenance.active === true,
  loggedIn: !!me.value,
  blockedByApi: blockedByApi.value,
  path: route.path
}))
</script>

<template>
  <UApp>
    <NuxtLoadingIndicator />

    <MaintenancePage v-if="gate === 'page'" />
    <ConnectionPage v-else-if="signInUnknown && !me && !route.meta.public" />
    <NuxtLayout v-else>
      <NuxtPage />
    </NuxtLayout>
    <StepUpDialog />
    <ApprovalPrompt />
  </UApp>
</template>
