import type { AuditEvent } from '../audit/audit-event.js';
import type { BroadcastDraft } from '../notifications/broadcast.js';

export const CONSOLE_AUDIENCE = ['developer'] as const;

const asString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

function changedKeys(details: Record<string, unknown>): string[] {
  const changes = Array.isArray(details.changes) ? (details.changes as { key?: unknown }[]) : [];
  return changes.map((change) => asString(change.key)).filter(Boolean);
}

const MODE_WORDS: Record<string, string> = { single: 'one-instance', rolling: 'rolling', all: 'full' };

/** What every developer is told about a console event. Never carries a configuration value. */
export function consoleNotice(event: AuditEvent, actorName: string): BroadcastDraft | null {
  const details = event.details ?? {};
  const service = asString(details.service, 'api');
  const reason = asString(details.reason);
  const base = { audience: CONSOLE_AUDIENCE, category: 'system' as const, occurredAt: event.createdAt, actions: ['open-system-console'] };
  const keys = changedKeys(details).join(', ');
  const version = typeof details.version === 'number' ? ` (version ${details.version})` : '';
  const by = actorName ? `${actorName}` : 'Someone';
  switch (event.action) {
    case 'system:config-change':
    case 'system:config-restore':
      return { ...base, type: `system.${event.action.slice(7)}`, severity: 'warning', title: 'Configuration changed', body: `${by} changed the ${service} configuration${version}: ${keys}. Reason: ${reason}`, changes: { service, keys: changedKeys(details) } };
    case 'system:config-propose':
      return { ...base, type: 'system.config-propose', severity: 'warning', title: 'A configuration change needs approval', body: `${by} proposed a change to the ${service} configuration${version}: ${keys}. A second developer must approve it. Reason: ${reason}`, changes: { service, keys: changedKeys(details) } };
    case 'system:config-approve':
      return { ...base, type: 'system.config-approve', severity: 'warning', title: 'A configuration change was approved', body: `${by} approved the ${service} configuration change${version}: ${keys}.`, changes: { service, keys: changedKeys(details) } };
    case 'system:restart':
      return { ...base, type: 'system.restart', severity: 'warning', title: 'A restart was requested', body: `${by} asked for a ${MODE_WORDS[asString(details.mode)] ?? 'full'} restart of the ${service} servers. Reason: ${reason}` };
    case 'system:restart-stalled':
      return { ...base, type: 'system.restart-stalled', severity: 'critical', title: 'A rolling restart was stopped', body: `A restarted ${service} server did not come back in time, so the remaining servers were left running.` };
    default:
      return null;
  }
}

export const CONSOLE_ACTIONS = new Set(['system:config-change', 'system:config-restore', 'system:config-propose', 'system:config-approve', 'system:restart', 'system:restart-stalled']);
