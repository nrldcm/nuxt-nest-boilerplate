import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import {
  ENVIRONMENT_ATTRIBUTES,
  RESOURCE_ATTRIBUTES,
  RESOURCE_LABELS,
  resourceAttribute,
  SUBJECT_ATTRIBUTES,
  type AttributeDefinition,
} from '../access-control/attributes.js';
import { OPERATORS, validateCondition } from '../access-control/condition.js';
import { assertCanDelegate, validateFields } from '../access-control/delegation.js';
import { actionsMatching, describePermission, FIELD_SCOPED_ACTIONS, resourceTypeOf, resourceTypesOf, type Action } from '../access-control/permissions.js';
import { PolicyStore } from '../access-control/policy-store.service.js';
import { diffFields } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthUserLoader } from '../auth/auth-user.loader.js';
import type { AuthUser } from '../auth/auth-user.js';
import { toPage, type Page } from '../common/http/pagination.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { roleResource } from '../roles/roles.service.js';
import { RoleEntity } from '../roles/entities/role.entity.js';
import { ReadReplica } from '../database/read-replica.js';
import { UserEntity } from '../users/entities/user.entity.js';
import { userResource } from '../users/users.service.js';
import { PolicyEntity } from './entities/policy.entity.js';
import type {
  CreatePolicyInput,
  ListPoliciesQuery,
  PolicyResponse,
  SimulateInput,
  UpdatePolicyInput,
} from './policies.schemas.js';

export function policyResource(policy: Pick<PolicyEntity, 'id' | 'name' | 'effect' | 'isSystem'>) {
  return { id: policy.id, name: policy.name, effect: policy.effect, isSystem: policy.isSystem };
}

/** A policy in plain words for the audit trail: no ids, no raw condition trees. */
function policyView(policy: Pick<PolicyEntity, 'description' | 'effect' | 'actions' | 'condition' | 'fields' | 'enabled'>, edited = false): Record<string, unknown> {
  return {
    description: policy.description,
    effect: policy.effect === 'allow' ? 'Allow' : policy.effect === 'deny' ? 'Deny' : policy.effect,
    actions: (policy.actions ?? []).map(describePermission),
    conditions: policy.condition ? (edited ? 'Conditions edited' : 'Limited by conditions') : 'No conditions',
    fields: policy.fields ?? [],
    enabled: policy.enabled ? 'On' : 'Off',
  };
}

/** The fields of a policy that differ, in plain words; a changed condition shows even when both sides are "limited". */
function policyChanges(before: PolicyEntity, after: PolicyEntity) {
  const conditionEdited = !!before.condition && !!after.condition && JSON.stringify(before.condition) !== JSON.stringify(after.condition);
  return diffFields(policyView(before), policyView(after, conditionEdited));
}

function toPolicyResponse(policy: PolicyEntity): PolicyResponse {
  return {
    id: policy.id,
    name: policy.name,
    description: policy.description,
    effect: policy.effect,
    actions: policy.actions,
    condition: policy.condition,
    fields: policy.fields,
    enabled: policy.enabled,
    isSystem: policy.isSystem,
    createdAt: policy.createdAt.toISOString(),
    updatedAt: policy.updatedAt.toISOString(),
  };
}

function describeAttributes(record: Record<string, AttributeDefinition>) {
  return Object.entries(record).map(([name, d]) => ({
    name,
    type: d.type,
    ...(d.enum ? { enum: [...d.enum] } : {}),
    description: d.description,
    ...(d.label ? { label: d.label } : {}),
    ...(d.input ? { input: d.input } : {}),
    ...(d.advanced ? { advanced: true } : {}),
  }));
}

@Injectable()
export class PoliciesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly store: PolicyStore,
    private readonly audit: AuditService,
    private readonly loader: AuthUserLoader,
    private readonly replica: ReadReplica,
  ) {}

  private get policies() {
    return this.dataSource.getRepository(PolicyEntity);
  }

  attributes() {
    return {
      operators: [...OPERATORS],
      subject: describeAttributes(SUBJECT_ATTRIBUTES),
      environment: describeAttributes(ENVIRONMENT_ATTRIBUTES),
      resources: Object.fromEntries(
        Object.entries(RESOURCE_ATTRIBUTES).map(([type, attrs]) => [type, describeAttributes(attrs)]),
      ),
      resourceLabels: { ...RESOURCE_LABELS } as Record<string, string>,
      fieldScopedActions: Object.fromEntries(Object.entries(FIELD_SCOPED_ACTIONS).map(([action, fields]) => [action, [...fields]])),
      timeZone: this.access.timeZone(),
    };
  }

  async list(actor: AuthUser, query: ListPoliciesQuery): Promise<Page<PolicyResponse>> {
    const scope = await this.access.scope(actor, 'policies:read');
    const [rows, total] = await this.replica.run((manager) => {
      const qb = manager.getRepository(PolicyEntity).createQueryBuilder('p');
      this.access.applyScope(qb, 'p', 'policies', scope);
      if (query.effect) qb.andWhere('p.effect = :effect', { effect: query.effect });
      if (query.enabled !== undefined) qb.andWhere('p.enabled = :enabled', { enabled: query.enabled });
      return qb
        .orderBy('p.name', 'ASC')
        .skip((query.page - 1) * query.limit)
        .take(query.limit)
        .getManyAndCount();
    });
    return toPage(rows.map(toPolicyResponse), total, query);
  }

  async get(actor: AuthUser, id: string): Promise<PolicyResponse> {
    return toPolicyResponse(await this.loadVisible(actor, id));
  }

  async create(actor: AuthUser, input: CreatePolicyInput): Promise<PolicyResponse> {
    this.checkDefinition(actor, input.effect, input.actions, input.condition ?? null, input.fields ?? null);
    const id = newId();
    await this.access.enforce(actor, 'policies:create', policyResource({ id, name: input.name, effect: input.effect, isSystem: false }));
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(PolicyEntity).insert({
          id,
          name: input.name,
          description: input.description ?? null,
          effect: input.effect,
          actions: input.actions,
          condition: input.condition ?? null,
          fields: input.fields ?? null,
          enabled: input.enabled,
          isSystem: false,
          createdById: actor.id,
          updatedById: actor.id,
        });
        await this.audit.record(
          {
            action: 'policies:create',
            outcome: 'success',
            actorId: actor.id,
            resourceType: 'policies',
            resourceId: id,
            details: input,
            targetLabel: input.name,
            changes: diffFields(
              { description: null, effect: null, actions: [], conditions: null, fields: [], enabled: null },
              policyView({ description: input.description ?? null, effect: input.effect, actions: input.actions, condition: input.condition ?? null, fields: input.fields ?? null, enabled: input.enabled }),
            ),
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A policy with this name already exists');
      throw error;
    }
    this.store.invalidate();
    return this.get(actor, id);
  }

  async update(actor: AuthUser, id: string, input: UpdatePolicyInput): Promise<PolicyResponse> {
    const policy = await this.loadMutable(actor, id, 'policies:update');
    const next = { ...policy, ...input };
    this.checkDefinition(actor, next.effect, next.actions, next.condition, next.fields);
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, policy, { ...input, updatedById: actor.id });
      await this.audit.record(
        {
          action: 'policies:update',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'policies',
          resourceId: id,
          details: { before: toPolicyResponse(policy), changes: input },
          targetLabel: policy.name,
          changes: policyChanges(policy, { ...policy, ...input } as PolicyEntity),
        },
        manager,
      );
    });
    this.store.invalidate();
    return this.get(actor, id);
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const policy = await this.loadMutable(actor, id, 'policies:delete');
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(PolicyEntity).delete({ id });
      await this.audit.record(
        {
          action: 'policies:delete',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'policies',
          resourceId: id,
          details: { policy: toPolicyResponse(policy) },
          targetLabel: policy.name,
        },
        manager,
      );
    });
    this.store.invalidate();
  }

  async simulate(actor: AuthUser, input: SimulateInput) {
    const target = await this.dataSource.getRepository(UserEntity).findOneBy({ id: input.userId });
    const subject = target ? await this.loader.load(target.id) : null;
    if (!target || !subject || !(await this.access.decide(actor, 'users:read', userResource(target))).allowed) {
      throw new NotFoundException('User not found');
    }
    const action = input.action as Action;
    const resource = input.resourceId
      ? await this.loadResource(resourceTypeOf(action), input.resourceId)
      : input.resource
        ? this.checkResourceAttributes(action, input.resource)
        : undefined;
    const environment = this.access.simulatedEnvironment(input.environment);
    const decision = await this.access.decide(subject.user, action, resource, environment);
    return {
      ...decision,
      evaluated: {
        subject: { ...this.access.subjectOf(subject.user) },
        environment: { ...environment },
        resource: resource ?? null,
      },
    };
  }

  private checkResourceAttributes(action: Action, attributes: Record<string, unknown>) {
    const type = resourceTypeOf(action);
    const unknown = Object.keys(attributes).filter((name) => !resourceAttribute(type, name));
    if (unknown.length > 0) throw new BadRequestException(`Unknown ${type} attributes: ${unknown.join(', ')}`);
    const complete = Object.fromEntries(Object.keys(RESOURCE_ATTRIBUTES[type]).map((name) => [name, null]));
    return { ...complete, ...attributes };
  }

  private async loadResource(type: string, id: string): Promise<Record<string, unknown>> {
    if (type === 'users') {
      const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id });
      if (user) return userResource(user);
    } else if (type === 'roles') {
      const role = await this.dataSource.getRepository(RoleEntity).findOneBy({ id });
      if (role) return roleResource(role);
    } else if (type === 'policies') {
      const policy = await this.policies.findOneBy({ id });
      if (policy) return policyResource(policy);
    } else {
      throw new BadRequestException(`Simulate ${type} with resource attributes instead of resourceId`);
    }
    throw new NotFoundException('Resource not found');
  }

  private checkDefinition(
    actor: AuthUser,
    effect: 'allow' | 'deny',
    actions: string[],
    condition: CreatePolicyInput['condition'],
    fields: string[] | null,
  ): void {
    if (effect === 'deny') {
      if (fields) throw new BadRequestException('fields only apply to allow policies');
      if (actions.some((pattern) => actionsMatching(pattern).some((a) => a.startsWith('policies:')))) {
        throw new BadRequestException('Deny policies cannot cover policies:* actions; that could lock everyone out');
      }
    }
    if (condition) {
      const problems = validateCondition(condition, resourceTypesOf(actions));
      if (problems.length > 0) throw new BadRequestException(problems);
    }
    if (fields) validateFields(actions, fields, 'fields');
    if (effect === 'allow') assertCanDelegate(actor, actions);
  }

  private async loadVisible(actor: AuthUser, id: string): Promise<PolicyEntity> {
    const policy = await this.policies.findOneBy({ id });
    if (!policy || !(await this.access.decide(actor, 'policies:read', policyResource(policy))).allowed) {
      throw new NotFoundException('Policy not found');
    }
    return policy;
  }

  private async loadMutable(actor: AuthUser, id: string, action: Action): Promise<PolicyEntity> {
    const policy = await this.loadVisible(actor, id);
    if (policy.isSystem) throw new ForbiddenException('Built-in policies cannot be changed');
    await this.access.enforce(actor, action, policyResource(policy), id);
    return policy;
  }


  private async versionedUpdate(manager: EntityManager, policy: PolicyEntity, changes: Partial<PolicyEntity>) {
    const result = await manager
      .createQueryBuilder()
      .update(PolicyEntity)
      .set(changes)
      .where('id = :id', { id: policy.id })
      .andWhere('row_version = :version', { version: policy.rowVersion })
      .execute();
    if (result.affected !== 1) throw new ConflictException('The policy was modified concurrently; reload it and try again');
  }
}
