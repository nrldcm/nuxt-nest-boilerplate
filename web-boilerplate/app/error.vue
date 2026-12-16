<script setup lang="ts">
import type { NuxtError } from '#app'

const props = defineProps<{
  error: NuxtError
}>()

// Plain wording only: no status codes, ids or raw error text on this page.
const shown = computed(() => {
  if (props.error.statusCode === 403) return { title: 'Access denied', message: 'Your role does not include access to this page.' }
  if (props.error.statusCode === 404) return { title: 'Page not found', message: 'The page you are looking for does not exist or was moved.' }
  return { title: 'Something went wrong', message: 'Try again, or go back to the dashboard.' }
})

useSeoMeta({
  title: () => shown.value.title
})

useHead({
  htmlAttrs: {
    lang: 'en'
  }
})

// Development only: the real error details for developers, once, when the page mounts.
onMounted(() => {
  if (!import.meta.dev) return
  const { statusCode, statusMessage, message, data } = props.error
  console.warn('[error.vue] page error', { statusCode, statusMessage, message, data })
})

const clear = () => clearError({ redirect: '/' })
</script>

<template>
  <UApp>
    <UError
      :error="{ statusMessage: shown.title, message: shown.message }"
      :clear="{ label: 'Back to dashboard', onClick: clear }"
    />
  </UApp>
</template>
