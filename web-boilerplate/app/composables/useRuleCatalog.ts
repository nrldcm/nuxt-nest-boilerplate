/**
 * Everything a rule can check, from the API. One request, shared by the policy form, the role editor and the simulator.
 * `catalog` stays null when this account may not read it; the forms then offer the text version.
 */
export function useRuleCatalog() {
  const { canAny } = usePermissions()
  const permitted = computed(() => canAny(['policies:read', 'roles:read']))
  const result = useRpcData('policies.attributes', {}, { key: 'rule-catalog', enabled: permitted })
  return { catalog: result.data, loading: computed(() => permitted.value && result.loading.value) }
}
