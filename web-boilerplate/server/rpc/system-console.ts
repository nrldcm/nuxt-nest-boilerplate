import type { OpParsed } from '../../shared/rpc/contract'
import type { SystemOpName, SystemOpOutputs } from '../../shared/rpc/system-console'
import type { ConfigChange, ConfigDiff, ConfigItem, ConfigList, ConfigVersion, ConfigVersionPage } from '../../shared/types/system-console'
import type { OpContext } from './context'
import { activityHandlers } from './system-activities'

const V1 = '/api/v1'
const SYSTEM = `${V1}/system`

type SystemHandlers = { [K in SystemOpName]: (ctx: OpContext, input: OpParsed<K>) => Promise<SystemOpOutputs[K]> }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * A secret value never reaches the browser. The API already sends only a fingerprint and the last
 * 4 characters; they are dropped here too, so the browser can only learn "set" or "not set".
 */
export function cleanItem(item: ConfigItem & { hint?: unknown }): ConfigItem {
  const { hint: _hint, ...rest } = item
  return item.type === 'secret' ? { ...rest, value: null } : rest
}

export function cleanList(list: ConfigList): ConfigList {
  return isObject(list) && Array.isArray(list.items) ? { ...list, items: list.items.map(cleanItem) } : list
}

/** In the history a secret only says "Changed": its fingerprints are not forwarded. */
export function cleanChange(change: ConfigChange): ConfigChange {
  return change.secret ? { ...change, from: null, to: null } : change
}

export function cleanVersion(version: ConfigVersion): ConfigVersion {
  return isObject(version) && Array.isArray(version.changes) ? { ...version, changes: version.changes.map(cleanChange) } : version
}

export function cleanPage(page: ConfigVersionPage): ConfigVersionPage {
  return isObject(page) && Array.isArray(page.items) ? { ...page, items: page.items.map(cleanVersion) } : page
}

export function cleanDiff(diff: ConfigDiff): ConfigDiff {
  return isObject(diff) && Array.isArray(diff.changes) ? { ...diff, changes: diff.changes.map(cleanChange) } : diff
}

export const systemHandlers: SystemHandlers = {
  'system.status': ctx => ctx.api({ method: 'GET', path: `${SYSTEM}/status` }),
  'system.config': async (ctx, input) => cleanList(await ctx.api<ConfigList>({ method: 'GET', path: `${SYSTEM}/config`, query: { service: input.service } })),
  'system.configChange': async (ctx, input) => cleanVersion(await ctx.api<ConfigVersion>({
    method: 'PUT',
    path: `${SYSTEM}/config`,
    body: { service: input.service, reason: input.reason, changes: input.changes },
    stepUp: 'sensitive'
  })),
  'system.versions': async (ctx, input) => cleanPage(await ctx.api<ConfigVersionPage>({ method: 'GET', path: `${SYSTEM}/config/versions`, query: input })),
  'system.version': async (ctx, input) => cleanVersion(await ctx.api<ConfigVersion>({ method: 'GET', path: `${SYSTEM}/config/versions/${input.id}` })),
  'system.versionDiff': async (ctx, input) => cleanDiff(await ctx.api<ConfigDiff>({ method: 'GET', path: `${SYSTEM}/config/versions/${input.id}/diff`, query: { against: input.against } })),
  'system.versionRestore': async (ctx, input) => cleanVersion(await ctx.api<ConfigVersion>({
    method: 'POST',
    path: `${SYSTEM}/config/versions/${input.id}/restore`,
    body: { reason: input.reason },
    stepUp: 'sensitive'
  })),
  'system.versionApprove': async (ctx, input) => cleanVersion(await ctx.api<ConfigVersion>({ method: 'POST', path: `${SYSTEM}/config/versions/${input.id}/approve`, stepUp: 'sensitive' })),
  'system.versionReject': async (ctx, input) => cleanVersion(await ctx.api<ConfigVersion>({
    method: 'POST',
    path: `${SYSTEM}/config/versions/${input.id}/reject`,
    body: { reason: input.reason },
    stepUp: 'sensitive'
  })),
  'system.instances': (ctx, input) => ctx.api({ method: 'GET', path: `${SYSTEM}/instances`, query: input }),
  'system.restart': (ctx, input) => ctx.api({
    method: 'POST',
    path: `${SYSTEM}/restart`,
    body: { service: input.service, mode: input.mode, ...(input.instanceId ? { instanceId: input.instanceId } : {}), reason: input.reason },
    stepUp: 'sensitive'
  }),
  ...activityHandlers
}
