import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/**
 * The audit_trail table holds two kinds of entry, kept for different times:
 *  - the audit trail: changes to accounts, roles, policies, settings, connected apps and the system, and refused attempts at them;
 *  - audit logs: sign-ins, verification steps, devices, sessions and other security events.
 * An entry belongs to the audit trail when its action starts with one of these.
 */
export const TRAIL_ACTION_PREFIXES = ['users:', 'roles:', 'policies:', 'settings:', 'sso-clients:', 'system:', 'audit:'] as const;

export const isTrailAction = (action: string): boolean => TRAIL_ACTION_PREFIXES.some((prefix) => action.startsWith(prefix));

/** Adds "belongs to the audit trail" (or its opposite) to a query on audit_trail, with `alias` as the table's alias. */
export function whereTrailClass<T extends ObjectLiteral>(qb: SelectQueryBuilder<T>, alias: string, inTrail: boolean): SelectQueryBuilder<T> {
  const params: Record<string, string> = {};
  const tests = TRAIL_ACTION_PREFIXES.map((prefix, i) => {
    params[`trailPrefix${i}`] = `${prefix}%`;
    return `${alias}.action LIKE :trailPrefix${i}`;
  });
  return qb.andWhere(inTrail ? `(${tests.join(' OR ')})` : `NOT (${tests.join(' OR ')})`, params);
}
