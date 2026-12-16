import type { SecuritySettings } from '#shared/types/identity-spec'

/** Whether the person switched the in-app authenticator on, and whether it is allowed at all. Shared by the shell icon and the profile card. */
export function useInAppAuthenticator() {
  const state = useState('inapp-authenticator', () => ({ enabled: false, available: false, owner: null as string | null }))
  const rpc = useRpc()
  const { me } = useAuth()
  const who = () => me.value?.id ?? 'me'
  // Settings read for another person (after signing out and in again) are never used.
  const loaded = () => state.value.owner === who()

  /** The icon is only shown when the person turned it on and the organization and feature switch still allow it. */
  const visible = computed(() => state.value.owner === who() && state.value.enabled && state.value.available)

  function apply(settings: Pick<SecuritySettings, 'inappAuthenticator'> | null | undefined) {
    const value = settings?.inappAuthenticator
    if (!value) return
    state.value = { enabled: value.enabled === true, available: value.available === true, owner: who() }
  }

  /** Reads the setting once per visit; a failure leaves the icon hidden. */
  async function load() {
    if (loaded()) return
    try {
      apply(await rpc.call('auth.securitySettings'))
    } catch {
      // The shell never breaks because of this icon.
    }
  }

  function set(enabled: boolean) {
    state.value = { ...state.value, enabled, owner: who() }
  }

  return { state, visible, apply, load, set }
}
