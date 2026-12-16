import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireAnyPermission, RequirePermission } from '../access-control/access.policy.js';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiCommonErrors, ApiConflict, ApiNotFound } from '../common/http/error-response.js';
import { uuidSchema } from '../common/http/pagination.js';
import {
  attributeCatalogSchema,
  createPolicySchema,
  decisionSchema,
  listPoliciesQuerySchema,
  policyPageSchema,
  policySchema,
  simulateSchema,
  updatePolicySchema,
  type CreatePolicyInput,
  type ListPoliciesQuery,
  type SimulateInput,
  type UpdatePolicyInput,
} from './policies.schemas.js';
import { PoliciesService } from './policies.service.js';

@ApiTags('Policies')
@ApiCommonErrors()
@Controller('policies')
export class PoliciesController {
  constructor(private readonly policies: PoliciesService) {}

  @Get()
  @RequirePermission('policies:read')
  @ApiOperation({ summary: 'List access policies' })
  @ApiOkResponse({ standardSchema: policyPageSchema })
  list(@CurrentUser() actor: AuthUser, @Query({ schema: listPoliciesQuerySchema }) query: ListPoliciesQuery) {
    return this.policies.list(actor, query);
  }

  @Get('attributes')
  @RequireAnyPermission('policies:read', 'roles:read')
  @ApiOperation({ summary: 'Attributes and operators available to ABAC conditions', description: 'Everything a rule builder needs, taken from the attribute registry. Also readable with `roles:read`, because grants use the same conditions.' })
  @ApiOkResponse({ standardSchema: attributeCatalogSchema })
  attributes() {
    return this.policies.attributes();
  }

  @Post('simulate')
  @HttpCode(200)
  @RequirePermission('policies:simulate')
  @ApiOperation({
    summary: 'Explain an access decision',
    description: 'Evaluates RBAC grants, PBAC policies and ABAC conditions for a user, action, resource and environment.',
  })
  @ApiOkResponse({ standardSchema: decisionSchema })
  @ApiNotFound('User or resource')
  simulate(@CurrentUser() actor: AuthUser, @Body({ schema: simulateSchema }) body: SimulateInput) {
    return this.policies.simulate(actor, body);
  }

  @Get(':id')
  @RequirePermission('policies:read')
  @ApiOperation({ summary: 'Get a policy' })
  @ApiOkResponse({ standardSchema: policySchema })
  @ApiNotFound('Policy')
  get(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.policies.get(actor, id);
  }

  @Post()
  @RequirePermission('policies:create')
  @ApiOperation({
    summary: 'Create a policy',
    description:
      'Deny policies override every grant. Allow policies grant actions to whoever matches the condition, ' +
      'so you can only create them for actions you hold unconditionally.',
  })
  @ApiCreatedResponse({ standardSchema: policySchema })
  @ApiConflict('A policy with this name already exists')
  create(@CurrentUser() actor: AuthUser, @Body({ schema: createPolicySchema }) body: CreatePolicyInput) {
    return this.policies.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('policies:update')
  @ApiOperation({ summary: 'Update a policy', description: 'Built-in policies cannot be changed.' })
  @ApiOkResponse({ standardSchema: policySchema })
  @ApiNotFound('Policy')
  @ApiConflict('Concurrent modification')
  update(
    @CurrentUser() actor: AuthUser,
    @Param('id', { schema: uuidSchema }) id: string,
    @Body({ schema: updatePolicySchema }) body: UpdatePolicyInput,
  ) {
    return this.policies.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('policies:delete')
  @ApiOperation({ summary: 'Delete a policy', description: 'Built-in policies cannot be deleted.' })
  @ApiNoContentResponse({ description: 'Policy deleted' })
  @ApiNotFound('Policy')
  remove(@CurrentUser() actor: AuthUser, @Param('id', { schema: uuidSchema }) id: string) {
    return this.policies.remove(actor, id);
  }
}
