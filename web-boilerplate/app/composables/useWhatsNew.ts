import { useLocalStorage } from '@vueuse/core'

/** The version of this build, and whether the person has looked at what is new in it. */
export function useWhatsNew() {
  const version = useRuntimeConfig().public.appVersion as string
  const seen = useLocalStorage<string | null>(WHATS_NEW_SEEN_KEY, null)
  // The browser's storage does not exist while the page is built on the server, so the dot waits for the browser.
  const ready = ref(false)
  onMounted(() => {
    ready.value = true
  })

  const label = computed(() => versionLabel(version))
  const isNew = computed(() => ready.value && hasNewVersion(version, seen.value))

  function markSeen() {
    seen.value = version
  }

  return { version, label, isNew, markSeen }
}
