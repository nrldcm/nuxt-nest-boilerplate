import type { Me } from '#shared/types/api'

export function useAuth() {
  const me = useState<Me | null>('me', () => null)
  const rpc = useRpc()

  const loggedIn = computed(() => !!me.value)

  async function load(): Promise<Me | null> {
    try {
      me.value = await rpc.call('auth.me')
    } catch (error) {
      if (isSessionError(error) || describeError(error).status === 401) {
        me.value = null
        return null
      }
      throw error
    }
    return me.value
  }

  async function signOut(): Promise<void> {
    try {
      await rpc.call('auth.logout')
    } finally {
      me.value = null
      await navigateTo('/login')
    }
  }

  return { me, loggedIn, load, signOut }
}

export function usePermissions() {
  const me = useState<Me | null>('me', () => null)
  const can = (code: string) => grantsAllow(me.value?.grants, code)
  const canAny = (codes: readonly string[]) => grantsAllowAny(me.value?.grants, codes)
  const canAll = (codes: readonly string[]) => codes.every(code => can(code))
  return { can, canAny, canAll }
}

export function useCan(permission: MaybeRefOrGetter<string>) {
  const { can } = usePermissions()
  return computed(() => can(toValue(permission)))
}
