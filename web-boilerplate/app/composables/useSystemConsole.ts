/**
 * Whether the System console exists (the API has it turned on) and whether this account may use it.
 * One request, shared by the sidebar, the command palette and every console page.
 */
export function useSystemConsole() {
  const { can } = usePermissions()
  const { me } = useAuth()
  const permitted = computed(() => CONSOLE_PERMISSIONS.some(code => can(code)))

  const result = useRpcData('system.status', {}, {
    key: `system-console-status:${me.value?.id ?? 'anon'}`,
    enabled: permitted
  })

  const availability = computed(() => consoleAvailability({
    permitted: permitted.value,
    status: result.data.value,
    error: result.error.value,
    loading: result.loading.value
  }))
  const visible = computed(() => availability.value === 'enabled')
  const canReadConfig = computed(() => can('system:config:read'))
  const home = computed(() => consoleHome(canReadConfig.value))

  return { ...result, permitted, availability, visible, home, canReadConfig }
}
