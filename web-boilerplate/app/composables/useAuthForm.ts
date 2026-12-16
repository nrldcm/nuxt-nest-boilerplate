export function useAuthTurnstile(action: string) {
  const siteKey = useRuntimeConfig().public.turnstileSiteKey as string
  const token = ref('')
  const failed = ref(false)
  const key = ref(0)
  const pending = computed(() => Boolean(siteKey) && !token.value)

  function renew() {
    token.value = ''
    key.value += 1
  }

  return { siteKey, token, failed, key, pending, renew, action, payload: () => (siteKey ? { turnstileToken: token.value } : {}) }
}
