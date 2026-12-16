import type { EffectiveGrant } from '#shared/types/api'

/** The same rule as the API: `*` covers everything except the system tools, which only the developer role opens. */
export function patternMatches(pattern: string, code: string): boolean {
  if (pattern === '*' && code.startsWith('system:')) return false
  if (pattern === '*' || pattern === code) return true
  return pattern.endsWith(':*') && code.startsWith(pattern.slice(0, -1))
}

export function grantsAllow(grants: readonly Pick<EffectiveGrant, 'permission'>[] | undefined, code: string): boolean {
  return !!grants?.some(grant => patternMatches(grant.permission, code))
}

export function grantsAllowAny(grants: readonly Pick<EffectiveGrant, 'permission'>[] | undefined, codes: readonly string[]): boolean {
  return codes.some(code => grantsAllow(grants, code))
}

export function grantFor(grants: readonly EffectiveGrant[] | undefined, code: string): EffectiveGrant[] {
  return grants?.filter(grant => patternMatches(grant.permission, code)) ?? []
}

export function allowedFields(grants: readonly EffectiveGrant[] | undefined, code: string, all: readonly string[]): readonly string[] {
  const matching = grantFor(grants, code)
  if (matching.length === 0) return []
  if (matching.some(grant => !grant.fields)) return all
  return [...new Set(matching.flatMap(grant => grant.fields ?? []))]
}
