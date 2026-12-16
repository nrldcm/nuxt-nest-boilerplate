import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { currentRequest } from '../common/request-context.js';
import { RuntimeConfigService } from '../system/runtime-config.service.js';
import type { EnvironmentAttributes, ResourceType, SubjectAttributes } from './attributes.js';
import type { Condition } from './condition.js';
import { environmentAt, simulatedEnvironment } from './environment.js';
import { evaluate, type AttributeBag, type Residual } from './evaluator.js';
import { FIELD_SCOPED_ACTIONS, grantsAction, matchesAction, resourceTypeOf, type Action } from './permissions.js';
import { PolicyStore } from './policy-store.service.js';
import { residualToSql, UntranslatableConditionError } from './sql.js';

export type DecisionReason = 'granted' | 'conditional' | 'denied-by-policy' | 'no-matching-grant';

export interface AccessDecision {
  allowed: boolean;
  reason: DecisionReason;
  /** Route-level only: allowed for some records, decided per record later. */
  conditional: boolean;
  grantedBy: string[];
  deniedBy: string[];
  /** Fields a field-scoped action may change; `null` means every field. */
  fields: string[] | null;
}

export type AccessScope = { kind: 'none' } | { kind: 'all' } | { kind: 'filter'; allow: Residual; deny: Residual };

interface Rule {
  source: string;
  condition: Condition | null;
  fields: string[] | null;
  valid: boolean;
}

let parameterSequence = 0;

/**
 * Policy decision point. Combines three layers with deny-overrides:
 *  1. PBAC deny policies: any match denies, whatever the grants say.
 *  2. RBAC grants from the user's roles and PBAC allow policies: a match allows.
 *  3. ABAC conditions on both decide whether a rule matches the subject, the
 *     resource and the environment.
 * Nothing matching means deny.
 */
@Injectable()
export class AccessControlService {
  private readonly logger = new Logger(AccessControlService.name);

  constructor(
    private readonly policies: PolicyStore,
    private readonly audit: AuditService,
    private readonly runtime: RuntimeConfigService,
  ) {}

  subjectOf(user: AuthUser): SubjectAttributes {
    return {
      id: user.id,
      email: user.email,
      department: user.department,
      status: user.status,
      roles: user.roles.map((r) => r.name),
      level: user.level,
      mfa: user.mfa,
    };
  }

  /** The time zone of `env.localHour` and `env.localDay`. */
  timeZone(): string {
    return this.runtime.scheduleTimeZone();
  }

  currentEnvironment(now = new Date()): EnvironmentAttributes {
    return environmentAt(now, currentRequest()?.ip ?? '0.0.0.0', this.timeZone());
  }

  /** The environment of a simulation: what is given, and the current one for the rest. */
  simulatedEnvironment(input: Partial<EnvironmentAttributes> = {}, now = new Date()): EnvironmentAttributes {
    return simulatedEnvironment(input, now, currentRequest()?.ip ?? '0.0.0.0', this.timeZone());
  }

  async decide(
    user: AuthUser,
    action: Action,
    resource?: Record<string, unknown>,
    environment?: EnvironmentAttributes,
  ): Promise<AccessDecision> {
    const bag: AttributeBag = { subject: this.subjectOf(user), env: environment ?? this.currentEnvironment(), resource };
    const { allowRules, denyRules } = await this.rulesFor(user, action);

    const deniedBy = denyRules
      .filter((rule) => {
        const result = rule.valid ? evaluate(rule.condition, bag) : true;
        return result === true || (resource !== undefined && result !== false);
      })
      .map((rule) => rule.source);
    if (deniedBy.length > 0) {
      return { allowed: false, reason: 'denied-by-policy', conditional: false, grantedBy: [], deniedBy, fields: [] };
    }

    const grantedBy: string[] = [];
    let conditional = false;
    let fields: Set<string> | null = new Set();
    for (const rule of allowRules) {
      const result = evaluate(rule.condition, bag);
      if (result === true) {
        grantedBy.push(rule.source);
        if (rule.fields === null) fields = null;
        else rule.fields.forEach((f) => fields?.add(f));
      } else if (result !== false) {
        conditional = true;
      }
    }

    const scopedFields = FIELD_SCOPED_ACTIONS[action];
    const permittedFields = fields === null ? null : [...fields].filter((f) => !scopedFields || scopedFields.includes(f));
    if (grantedBy.length > 0) {
      return { allowed: true, reason: 'granted', conditional: false, grantedBy, deniedBy: [], fields: permittedFields };
    }
    if (conditional && resource === undefined) {
      return { allowed: true, reason: 'conditional', conditional: true, grantedBy, deniedBy: [], fields: permittedFields };
    }
    return { allowed: false, reason: 'no-matching-grant', conditional: false, grantedBy, deniedBy: [], fields: [] };
  }

  /** Record-level check: returns the decision, or audits the denial and throws 403. */
  async enforce(
    user: AuthUser,
    action: Action,
    resource: Record<string, unknown>,
    resourceId?: string,
  ): Promise<AccessDecision> {
    const decision = await this.decide(user, action, resource);
    if (!decision.allowed) {
      await this.audit.record({
        action,
        outcome: 'denied',
        actorId: user.id,
        resourceType: resourceTypeOf(action),
        resourceId: resourceId ?? null,
        details: { reason: decision.reason, deniedBy: decision.deniedBy },
      });
      throw new ForbiddenException('You are not allowed to perform this action');
    }
    return decision;
  }

  /** Which records of a type the user may act on, for list queries. */
  async scope(user: AuthUser, action: Action): Promise<AccessScope> {
    const bag: AttributeBag = { subject: this.subjectOf(user), env: this.currentEnvironment() };
    const { allowRules, denyRules } = await this.rulesFor(user, action);

    const denies: Condition[] = [];
    for (const rule of denyRules) {
      const result = rule.valid ? evaluate(rule.condition, bag) : true;
      if (result === true) return { kind: 'none' };
      if (result !== false) denies.push(result);
    }

    const allows: Condition[] = [];
    let allowAll = false;
    for (const rule of allowRules) {
      const result = evaluate(rule.condition, bag);
      if (result === true) allowAll = true;
      else if (result !== false) allows.push(result);
    }
    if (!allowAll && allows.length === 0) return { kind: 'none' };
    if (allowAll && denies.length === 0) return { kind: 'all' };
    return {
      kind: 'filter',
      allow: allowAll ? true : allows.length === 1 ? allows[0]! : { any: allows },
      deny: denies.length === 0 ? false : denies.length === 1 ? denies[0]! : { any: denies },
    };
  }

  applyScope<T extends ObjectLiteral>(
    query: SelectQueryBuilder<T>,
    alias: string,
    resourceType: ResourceType,
    scope: AccessScope,
  ): SelectQueryBuilder<T> {
    if (scope.kind === 'all') return query;
    if (scope.kind === 'none') return query.andWhere('1=0');
    const context = {
      resourceType,
      alias,
      escape: (identifier: string) => query.escape(identifier),
      nextParam: () => `acl_${(parameterSequence = (parameterSequence + 1) % 1_000_000_000)}`,
    };
    try {
      const allow = residualToSql(scope.allow, context);
      const deny = residualToSql(scope.deny, context);
      return query.andWhere(`(${allow.sql} AND NOT ${deny.sql})`, { ...allow.params, ...deny.params });
    } catch (error) {
      if (!(error instanceof UntranslatableConditionError)) throw error;
      this.logger.error(`Access scope could not be translated, returning no rows: ${error.message}`);
      return query.andWhere('1=0');
    }
  }

  private async rulesFor(user: AuthUser, action: Action): Promise<{ allowRules: Rule[]; denyRules: Rule[] }> {
    const policies = (await this.policies.active()).filter((p) => p.actions.some((a) => matchesAction(a, action)));
    const fromPolicy = (p: (typeof policies)[number]): Rule => ({
      source: `policy:${p.name}`,
      condition: p.condition,
      fields: p.fields,
      valid: p.valid,
    });
    const allowRules: Rule[] = [
      ...user.grants
        .filter((grant) => grantsAction(grant.permission, action))
        .map((grant) => ({
          source: `role:${grant.role}/${grant.permission}`,
          condition: grant.condition,
          fields: grant.fields,
          valid: true,
        })),
      ...policies.filter((p) => p.effect === 'allow' && p.valid && p.actions.some((a) => grantsAction(a, action))).map(fromPolicy),
    ];
    const denyRules = policies.filter((p) => p.effect === 'deny').map(fromPolicy);
    return { allowRules, denyRules };
  }
}
