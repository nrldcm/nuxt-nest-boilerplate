import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { AccessControlService } from '../access-control/access-control.service.js';
import type { Action } from '../access-control/permissions.js';
import { change, diffFields } from '../audit/audit-changes.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth-user.js';
import { SessionsService } from '../auth/sessions/sessions.service.js';
import { randomToken, safeEqual, sha256Hex } from '../common/crypto/secrets.js';
import { newId } from '../database/columns.js';
import { isUniqueViolation } from '../database/errors.js';
import { SsoClientEntity, type SsoClientType } from './entities/sso.entities.js';
import { redirectUriProblem } from './sso-protocol.js';
import type { CreateSsoClientInput, SsoClientResponse, UpdateSsoClientInput } from './sso.schemas.js';

export function ssoClientResource(client: Pick<SsoClientEntity, 'id' | 'type' | 'enabled'>) {
  return { id: client.id, type: client.type, enabled: client.enabled };
}

function toResponse(client: SsoClientEntity): SsoClientResponse {
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    type: client.type,
    redirectUris: client.redirectUris,
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    allowedScopes: client.allowedScopes,
    enabled: client.enabled,
    secretRotatedAt: client.secretRotatedAt?.toISOString() ?? null,
    createdAt: client.createdAt.toISOString(),
    updatedAt: client.updatedAt.toISOString(),
  };
}

/** Secrets have 256 bits of entropy, so a SHA-256 is enough to store them: there is nothing to brute-force. */
const newSecret = (): string => `sso_${randomToken(32)}`;

@Injectable()
export class SsoClientsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
  ) {}

  private get clients() {
    return this.dataSource.getRepository(SsoClientEntity);
  }

  async list(actor: AuthUser): Promise<SsoClientResponse[]> {
    const scope = await this.access.scope(actor, 'sso-clients:read');
    const qb = this.clients.createQueryBuilder('c');
    this.access.applyScope(qb, 'c', 'sso-clients', scope);
    const rows = await qb.orderBy('c.name', 'ASC').getMany();
    return rows.map(toResponse);
  }

  async get(actor: AuthUser, id: string): Promise<SsoClientResponse> {
    return toResponse(await this.loadVisible(actor, id));
  }

  async create(actor: AuthUser, input: CreateSsoClientInput): Promise<{ client: SsoClientResponse; clientSecret: string | null }> {
    this.checkUris(input.type, input.redirectUris, input.postLogoutRedirectUris);
    const id = newId();
    await this.access.enforce(actor, 'sso-clients:manage', ssoClientResource({ id, type: input.type, enabled: input.enabled }), id);
    const clientSecret = input.type === 'confidential' ? newSecret() : null;
    const clientId = randomToken(18);
    try {
      await this.dataSource.transaction(async (manager) => {
        await manager.getRepository(SsoClientEntity).insert({
          id,
          clientId,
          name: input.name,
          type: input.type,
          secretHash: clientSecret ? sha256Hex(clientSecret) : null,
          redirectUris: input.redirectUris,
          postLogoutRedirectUris: input.postLogoutRedirectUris,
          allowedScopes: input.allowedScopes,
          enabled: input.enabled,
          createdById: actor.id,
          secretRotatedAt: null,
        });
        await this.audit.record(
          {
            action: 'sso-clients:create',
            outcome: 'success',
            actorId: actor.id,
            resourceType: 'sso-clients',
            resourceId: id,
            details: { clientId, name: input.name, type: input.type, redirectUris: input.redirectUris, allowedScopes: input.allowedScopes },
            targetLabel: input.name,
            changes: {
              type: change(null, input.type),
              redirectUris: change([], input.redirectUris),
              allowedScopes: change([], input.allowedScopes),
              enabled: change(null, input.enabled),
            },
          },
          manager,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Could not register the app; try again');
      throw error;
    }
    return { client: await this.get(actor, id), clientSecret };
  }

  async update(actor: AuthUser, id: string, input: UpdateSsoClientInput): Promise<SsoClientResponse> {
    const client = await this.loadMutable(actor, id);
    this.checkUris(client.type, input.redirectUris ?? client.redirectUris, input.postLogoutRedirectUris ?? client.postLogoutRedirectUris);
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, client, input);
      await this.audit.record(
        {
          action: 'sso-clients:update',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'sso-clients',
          resourceId: id,
          details: input,
          targetLabel: client.name,
          changes: diffFields(client as unknown as Record<string, unknown>, input as Record<string, unknown>),
        },
        manager,
      );
    });
    // Tokens that were already issued must not keep what the app just lost.
    const lostScope = input.allowedScopes && client.allowedScopes.some((scope) => !(input.allowedScopes as readonly string[]).includes(scope));
    if ((client.enabled && input.enabled === false) || lostScope) await this.sessions.terminateClient(client.clientId, 'revoked_by_admin');
    return this.get(actor, id);
  }

  async rotateSecret(actor: AuthUser, id: string): Promise<{ client: SsoClientResponse; clientSecret: string }> {
    const client = await this.loadMutable(actor, id);
    if (client.type !== 'confidential') throw new BadRequestException('Public clients have no secret');
    const clientSecret = newSecret();
    await this.dataSource.transaction(async (manager) => {
      await this.versionedUpdate(manager, client, { secretHash: sha256Hex(clientSecret), secretRotatedAt: new Date() });
      await this.audit.record(
        {
          action: 'sso-clients:rotate-secret',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'sso-clients',
          resourceId: id,
          targetLabel: client.name,
          changes: { clientSecret: change('previous', 'new') },
        },
        manager,
      );
    });
    return { client: await this.get(actor, id), clientSecret };
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const client = await this.loadMutable(actor, id);
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(SsoClientEntity).delete({ id });
      await this.audit.record(
        {
          action: 'sso-clients:delete',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'sso-clients',
          resourceId: id,
          details: { clientId: client.clientId, name: client.name },
          targetLabel: client.name,
        },
        manager,
      );
    });
    await this.sessions.terminateClient(client.clientId, 'revoked_by_admin');
  }

  // --- Used by the protocol endpoints ---

  /** An enabled client by its public id, or null. */
  async findActive(clientId: string): Promise<SsoClientEntity | null> {
    if (!clientId) return null;
    const client = await this.clients.findOneBy({ clientId });
    return client?.enabled ? client : null;
  }

  /**
   * Checks a client's credentials: a confidential client must send its secret, a public client must not send one.
   * The comparison takes the same time whether or not the client exists.
   */
  async authenticate(clientId: string | undefined, clientSecret: string | undefined): Promise<SsoClientEntity | null> {
    const client = clientId
      ? await this.clients.createQueryBuilder('c').addSelect('c.secretHash').where('c.client_id = :clientId', { clientId }).getOne()
      : null;
    const expected = client?.secretHash ?? sha256Hex(randomToken(32));
    const presented = clientSecret ? sha256Hex(clientSecret) : '';
    const secretMatches = safeEqual(expected, presented);
    if (!client?.enabled) return null;
    if (client.type === 'confidential') return secretMatches ? client : null;
    return clientSecret ? null : client;
  }

  private checkUris(type: SsoClientType, redirectUris: string[], postLogoutRedirectUris: string[]): void {
    const problems = [
      ...redirectUris.map((uri, i) => [`redirectUris[${i}]`, redirectUriProblem(uri, type)] as const),
      ...postLogoutRedirectUris.map((uri, i) => [`postLogoutRedirectUris[${i}]`, redirectUriProblem(uri, type)] as const),
    ].filter(([, problem]) => problem !== null);
    if (problems.length > 0) {
      throw new BadRequestException(problems.map(([field, problem]) => `${field} ${problem}`));
    }
    if (new Set(redirectUris).size !== redirectUris.length) throw new BadRequestException('redirectUris must not repeat');
  }

  private async loadVisible(actor: AuthUser, id: string, action: Action = 'sso-clients:read'): Promise<SsoClientEntity> {
    const client = await this.clients.findOneBy({ id });
    if (!client || !(await this.access.decide(actor, action, ssoClientResource(client))).allowed) {
      throw new NotFoundException('App not found');
    }
    return client;
  }

  private async loadMutable(actor: AuthUser, id: string): Promise<SsoClientEntity> {
    const client = await this.loadVisible(actor, id);
    await this.access.enforce(actor, 'sso-clients:manage', ssoClientResource(client), id);
    return client;
  }

  private async versionedUpdate(manager: EntityManager, client: SsoClientEntity, changes: Partial<SsoClientEntity>): Promise<void> {
    const result = await manager
      .createQueryBuilder()
      .update(SsoClientEntity)
      .set(changes)
      .where('id = :id', { id: client.id })
      .andWhere('row_version = :version', { version: client.rowVersion })
      .execute();
    if (result.affected !== 1) throw new ConflictException('The app was modified concurrently; reload it and try again');
  }
}
