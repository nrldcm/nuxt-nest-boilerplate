import { SSO_SCOPES } from '#shared/rpc/contract'

export type SsoScope = typeof SSO_SCOPES[number]

/** What each scope gives an app, shown next to the scope picker. */
export const SSO_SCOPE_OPTIONS: { value: SsoScope, label: string, description: string }[] = [
  { value: 'openid', label: 'openid', description: 'Sign the user in (required)' },
  { value: 'profile', label: 'profile', description: 'Name' },
  { value: 'email', label: 'email', description: 'Email address' },
  { value: 'roles', label: 'roles', description: 'Role names' },
  { value: 'offline_access', label: 'offline_access', description: 'Refresh tokens' },
  { value: 'api', label: 'api', description: 'Call this API as the user' },
  { value: 'notifications', label: 'notifications', description: 'Send messages to the user\'s notification bell' }
]

export const SSO_SCOPE_DEFAULTS: SsoScope[] = ['openid', 'profile', 'email']

/** The editable form of a client: URI lists are one per line. */
export interface SsoClientDraft {
  name: string
  redirectUris: string
  postLogoutRedirectUris: string
  allowedScopes: SsoScope[]
  enabled: boolean
}

export function linesToList(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(Boolean))]
}

export function listToLines(list: readonly string[]): string {
  return list.join('\n')
}

export function draftOf(client?: { name: string, redirectUris: string[], postLogoutRedirectUris: string[], allowedScopes: string[], enabled: boolean }): SsoClientDraft {
  if (!client) {
    return { name: '', redirectUris: '', postLogoutRedirectUris: '', allowedScopes: [...SSO_SCOPE_DEFAULTS], enabled: true }
  }
  return {
    name: client.name,
    redirectUris: listToLines(client.redirectUris),
    postLogoutRedirectUris: listToLines(client.postLogoutRedirectUris),
    allowedScopes: client.allowedScopes.filter((scope): scope is SsoScope => (SSO_SCOPES as readonly string[]).includes(scope)),
    enabled: client.enabled
  }
}

/** Field errors arrive per item (`redirectUris.2`); the form shows them per field. */
export function errorsByField(fieldErrors: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [path, message] of Object.entries(fieldErrors)) {
    const field = path.split('.')[0] ?? path
    result[field] ??= message
  }
  return result
}
