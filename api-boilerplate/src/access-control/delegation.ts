import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { validateCondition, type Condition } from './condition.js';
import { actionsMatching, FIELD_SCOPED_ACTIONS, isSystemAction, resourceTypesOf } from './permissions.js';

export interface RuleInput {
  permission: string;
  condition?: Condition | null;
  fields?: string[] | null;
}

/** Whether permission pattern `held` covers every action of `wanted`. `*` does not cover the system tools. */
export function covers(held: string, wanted: string): boolean {
  if (held === '*') return !isSystemAction(wanted);
  if (wanted === '*') return false;
  if (held.endsWith(':*')) return wanted.startsWith(held.slice(0, -1));
  return held === wanted;
}

export function fieldsAllowedFor(patterns: readonly string[]): Set<string> {
  return new Set(patterns.flatMap(actionsMatching).flatMap((a) => FIELD_SCOPED_ACTIONS[a] ?? []));
}

export function validateFields(patterns: readonly string[], fields: readonly string[], label: string): void {
  const allowed = fieldsAllowedFor(patterns);
  if (allowed.size === 0) throw new BadRequestException(`${label}: ${patterns.join(', ')} has no field-scoped actions`);
  const unknown = fields.filter((f) => !allowed.has(f));
  if (unknown.length > 0) throw new BadRequestException(`${label}: unknown fields ${unknown.join(', ')}`);
}

export function validateRule(rule: RuleInput, label: string): void {
  if (rule.condition) {
    const problems = validateCondition(rule.condition, resourceTypesOf([rule.permission]));
    if (problems.length > 0) throw new BadRequestException(problems.map((p) => `${label}: ${p}`));
  }
  if (rule.fields) validateFields([rule.permission], rule.fields, label);
}

/**
 * Prevents privilege escalation: nobody can hand out a permission they do not hold
 * unconditionally themselves. Super admins delegate freely, except the system tools: a role or policy
 * of their own making would otherwise open those to them.
 */
export function assertCanDelegate(actor: AuthUser, permissions: readonly string[]): void {
  const wantedHere = actor.isSuperAdmin ? permissions.filter(isSystemAction) : permissions;
  const held = actor.grants.filter((g) => g.condition === null && g.fields === null).map((g) => g.permission);
  const missing = wantedHere.filter((wanted) => !held.some((h) => covers(h, wanted)));
  if (missing.length > 0) {
    throw new ForbiddenException(`You cannot delegate permissions you do not fully hold: ${missing.join(', ')}`);
  }
}

/**
 * Whether a grant the actor holds is at least as broad as a grant in a role being handed out.
 * An unconditional grant needs an unconditional holder, and a field-limited holder only covers
 * the same fields or fewer. Conditions are not compared with each other: a conditional grant
 * is covered by any grant of the permission.
 */
function coversGrant(held: RuleInput, wanted: RuleInput): boolean {
  if (!covers(held.permission, wanted.permission)) return false;
  if (held.condition && !wanted.condition) return false;
  if (held.fields) return !!wanted.fields && wanted.fields.every((f) => held.fields!.includes(f));
  return true;
}

/** The grants of a role that the actor does not hold; empty for super admins. */
export function unassignableGrants(actor: AuthUser, grants: readonly RuleInput[]): RuleInput[] {
  if (actor.isSuperAdmin) return [];
  return grants.filter((wanted) => !actor.grants.some((held) => coversGrant(held, wanted)));
}

/**
 * Prevents privilege escalation through role assignment: a role's level being below the
 * actor's is not enough, the actor must also hold every grant the role carries.
 * Only super admins assign freely. That includes the developer role: they decide who runs the system
 * tools, but nobody can change their own roles or those of someone at their level.
 */
export function assertCanAssign(actor: AuthUser, roleName: string, grants: readonly RuleInput[]): void {
  const missing = unassignableGrants(actor, grants);
  if (missing.length > 0) {
    throw new ForbiddenException(
      `You cannot assign role ${roleName}: it grants permissions you do not hold: ${missing.map((g) => g.permission).join(', ')}`,
    );
  }
}
