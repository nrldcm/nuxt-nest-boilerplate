export function useUrlToken(): { token: Ref<string | null>, read: () => string | null } {
  const token = ref<string | null>(null)

  function read(): string | null {
    const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')
    const fromQuery = new URLSearchParams(window.location.search).get('token')
    const value = fromHash ?? fromQuery
    if (value) window.history.replaceState(window.history.state, '', window.location.pathname)
    token.value = value && value.length <= 256 ? value : null
    return token.value
  }

  return { token, read }
}
