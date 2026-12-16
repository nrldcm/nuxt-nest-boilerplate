import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { LessThan, type DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service.js';
import { env } from '../../config/env.js';
import { newId } from '../../database/columns.js';
import { isUniqueViolation } from '../../database/errors.js';
import { UserEntity } from '../../users/entities/user.entity.js';
import type { AuthUser } from '../auth-user.js';
import { FeaturePort, FirstFactorPort, StepUpPort, type DeviceInfo } from '../identity-ports.js';
import { SignupService } from '../signup.service.js';
import { OAuthStateEntity, UserIdentityEntity } from './entities/oauth.entities.js';
import { decryptSecret, encryptSecret, pkceChallenge, randomToken, sha256Hex } from './oauth-crypto.js';
import { FacebookClient, GoogleClient, OAuthProviderError, type OAuthProvider, type OAuthProviderClient, type ProviderCredentials, type SocialProfile } from './oauth.providers.js';
import type { OAuthCallbackInput, OAuthStartInput } from './oauth.schemas.js';

export interface OAuthSettings {
  redirectUris: string[];
  encryptionKey: string;
  credentials: Partial<Record<OAuthProvider, ProviderCredentials>>;
}

const STATE_TTL_MS = 10 * 60_000;
const STATE_RETENTION_MS = 24 * 3_600_000;

export type OAuthCallbackResult =
  | { kind: 'login'; result: unknown }
  | { kind: 'pending_approval' }
  | { kind: 'linked'; identity: IdentityView };

export interface IdentityView {
  id: string;
  provider: OAuthProvider;
  email: string | null;
  emailVerified: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export class LinkRequiredException extends ConflictException {
  constructor() {
    super({ message: 'An account with this email already exists. Sign in, then link this account from your profile.', errorCode: 'link_required' });
  }
}

const toView = (row: UserIdentityEntity): IdentityView => ({
  id: row.id,
  provider: row.provider,
  email: row.email,
  emailVerified: row.emailVerified,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
});

@Injectable()
export class OAuthService {
  private clients: Partial<Record<OAuthProvider, OAuthProviderClient>> | undefined;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly features: FeaturePort,
    private readonly firstFactor: FirstFactorPort,
    private readonly stepUp: StepUpPort,
    private readonly signup: SignupService,
  ) {}

  private get states() {
    return this.dataSource.getRepository(OAuthStateEntity);
  }

  private get identities() {
    return this.dataSource.getRepository(UserIdentityEntity);
  }

  protected settings(): OAuthSettings {
    const config = env();
    return {
      redirectUris: config.OAUTH_REDIRECT_URIS,
      encryptionKey: config.MFA_ENCRYPTION_KEY,
      credentials: {
        ...(config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
          ? { google: { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET } }
          : {}),
        ...(config.FACEBOOK_APP_ID && config.FACEBOOK_APP_SECRET
          ? { facebook: { clientId: config.FACEBOOK_APP_ID, clientSecret: config.FACEBOOK_APP_SECRET } }
          : {}),
      },
    };
  }

  protected createClient(provider: OAuthProvider, credentials: ProviderCredentials): OAuthProviderClient {
    return provider === 'google' ? new GoogleClient(credentials) : new FacebookClient(credentials);
  }

  private registry(): Partial<Record<OAuthProvider, OAuthProviderClient>> {
    if (!this.clients) {
      this.clients = {};
      for (const [provider, credentials] of Object.entries(this.settings().credentials) as [OAuthProvider, ProviderCredentials][]) {
        this.clients[provider] = this.createClient(provider, credentials);
      }
    }
    return this.clients;
  }

  /** Providers with credentials whose feature switch is on. */
  async enabledProviders(): Promise<OAuthProvider[]> {
    const configured = Object.keys(this.registry()) as OAuthProvider[];
    const flags = await Promise.all(configured.map((p) => this.features.isEnabled(`auth.social.${p}`)));
    return configured.filter((_, i) => flags[i]);
  }

  private async client(provider: OAuthProvider): Promise<OAuthProviderClient> {
    const client = this.registry()[provider];
    if (!client) throw new NotFoundException('This sign-in provider is not available');
    await this.features.assertEnabled(`auth.social.${provider}`);
    return client;
  }

  async start(provider: OAuthProvider, input: OAuthStartInput, actor: AuthUser | null, stepUpToken: string | undefined) {
    const client = await this.client(provider);
    if (!this.settings().redirectUris.includes(input.redirectUri)) throw new BadRequestException('redirectUri is not allowed');
    if (input.intent === 'link') {
      if (!actor) throw new UnauthorizedException('Sign in to link an account');
      await this.stepUp.assert(actor, stepUpToken, 'sensitive');
    }

    const state = randomToken(32);
    const codeVerifier = randomToken(32);
    const nonce = provider === 'google' ? randomToken(16) : null;
    const now = new Date();
    await this.states.delete({ expiresAt: LessThan(new Date(now.getTime() - STATE_RETENTION_MS)) }).catch(() => undefined);
    await this.states.insert({
      id: newId(),
      stateHash: sha256Hex(state),
      provider,
      codeVerifier: encryptSecret(codeVerifier, this.settings().encryptionKey),
      nonce,
      redirectUri: input.redirectUri,
      intent: input.intent,
      userId: input.intent === 'link' ? actor!.id : null,
      expiresAt: new Date(now.getTime() + STATE_TTL_MS),
      usedAt: null,
      createdAt: now,
    });
    return {
      authorizationUrl: client.authorizationUrl({
        redirectUri: input.redirectUri,
        state,
        codeChallenge: pkceChallenge(codeVerifier),
        nonce: nonce ?? '',
      }),
    };
  }

  /** Claims the state with one conditional UPDATE, so a replay or a race can use it only once. */
  private async claimState(provider: OAuthProvider, state: string): Promise<OAuthStateEntity> {
    const hash = sha256Hex(state);
    const now = new Date();
    const claimed = await this.states
      .createQueryBuilder()
      .update()
      .set({ usedAt: now })
      .where('state_hash = :hash', { hash })
      .andWhere('provider = :provider', { provider })
      .andWhere('used_at IS NULL')
      .andWhere('expires_at > :now', { now })
      .updateEntity(false)
      .execute();
    const row = claimed.affected === 1 ? await this.states.findOneBy({ stateHash: hash }) : null;
    if (!row) {
      await this.audit.record({ action: 'auth:oauth-login', outcome: 'denied', details: { provider, reason: 'invalid-state' } });
      throw new BadRequestException({ message: 'The sign-in attempt is invalid or has expired', errorCode: 'invalid_token' });
    }
    return row;
  }

  async callback(provider: OAuthProvider, input: OAuthCallbackInput, device: DeviceInfo): Promise<OAuthCallbackResult> {
    const client = await this.client(provider);
    const state = await this.claimState(provider, input.state);

    let profile: SocialProfile;
    try {
      profile = await client.exchange({
        code: input.code,
        redirectUri: state.redirectUri,
        codeVerifier: decryptSecret(state.codeVerifier, this.settings().encryptionKey),
        nonce: state.nonce ?? '',
      });
    } catch (error) {
      if (!(error instanceof OAuthProviderError)) throw error;
      await this.audit.record({
        action: 'auth:oauth-login',
        outcome: 'denied',
        actorId: state.userId,
        details: { provider, reason: error.message },
      });
      throw new UnauthorizedException({ message: 'The sign-in with this provider failed', errorCode: 'invalid_token' });
    }

    if (state.intent === 'link') return { kind: 'linked', identity: await this.link(provider, state.userId, profile) };
    return this.login(provider, profile, device);
  }

  private async link(provider: OAuthProvider, userId: string | null, profile: SocialProfile): Promise<IdentityView> {
    if (!userId) throw new BadRequestException({ message: 'The sign-in attempt is invalid or has expired', errorCode: 'invalid_token' });
    const existing = await this.identities.findOneBy({ provider, subject: profile.subject });
    if (existing) {
      throw new ConflictException(
        existing.userId === userId ? 'This account is already linked' : 'This account is already linked to another user',
      );
    }
    if (await this.identities.existsBy({ userId, provider })) {
      throw new ConflictException(`A ${provider} account is already linked; unlink it first`);
    }
    const row: UserIdentityEntity = {
      id: newId(),
      userId,
      provider,
      subject: profile.subject,
      email: profile.email,
      emailVerified: profile.emailVerified,
      createdAt: new Date(),
      lastUsedAt: null,
    };
    try {
      await this.identities.insert({ ...row });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This account is already linked');
      throw error;
    }
    await this.audit.record({
      action: 'auth:identity-link',
      outcome: 'success',
      actorId: userId,
      resourceType: 'users',
      resourceId: userId,
      details: { provider, identityId: row.id },
    });
    return toView(row);
  }

  private async login(provider: OAuthProvider, profile: SocialProfile, device: DeviceInfo): Promise<OAuthCallbackResult> {
    const identity = await this.identities.findOneBy({ provider, subject: profile.subject });
    if (identity) {
      const user = await this.dataSource.getRepository(UserEntity).findOneBy({ id: identity.userId });
      if (!user) throw new UnauthorizedException('The sign-in with this provider failed');
      if (user.status === 'pending') {
        await this.audit.record({ action: 'auth:oauth-login', outcome: 'denied', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { provider, reason: 'status-pending' } });
        return { kind: 'pending_approval' };
      }
      if (user.status !== 'active' || (user.lockedUntil && user.lockedUntil > new Date())) {
        await this.audit.record({ action: 'auth:oauth-login', outcome: 'denied', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { provider, reason: `status-${user.status}` } });
        throw new UnauthorizedException('The sign-in with this provider failed');
      }
      await this.identities.update({ id: identity.id }, { lastUsedAt: new Date() });
      const result = await this.firstFactor.complete(user, device, provider);
      await this.audit.record({ action: 'auth:oauth-login', outcome: 'success', actorId: user.id, resourceType: 'users', resourceId: user.id, details: { provider } });
      return { kind: 'login', result };
    }

    if (!profile.email) {
      await this.audit.record({ action: 'auth:oauth-login', outcome: 'denied', details: { provider, reason: 'no-email' } });
      throw new BadRequestException('The provider did not share an email address, which is required to create an account');
    }

    const owner = await this.dataSource.getRepository(UserEntity).findOneBy({ email: profile.email });
    if (owner && profile.emailVerified) {
      await this.audit.record({ action: 'auth:oauth-login', outcome: 'denied', actorId: owner.id, resourceType: 'users', resourceId: owner.id, details: { provider, reason: 'link-required' } });
      throw new LinkRequiredException();
    }
    // An unverified provider email never reveals or touches an existing account: same answer as a new sign-up.
    if (owner) return { kind: 'pending_approval' };

    await this.signup.createSocialUser(provider, profile);
    return { kind: 'pending_approval' };
  }

  async listIdentities(userId: string): Promise<IdentityView[]> {
    const rows = await this.identities.find({ where: { userId }, order: { createdAt: 'ASC' } });
    return rows.map(toView);
  }

  async unlink(actor: AuthUser, identityId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      // Locks the user row so two concurrent unlinks cannot each see the other identity as the remaining method.
      await manager.getRepository(UserEntity).update({ id: actor.id }, { updatedAt: new Date() });
      const identity = await manager.getRepository(UserIdentityEntity).findOneBy({ id: identityId, userId: actor.id });
      if (!identity) throw new NotFoundException('Linked account not found');
      const user = await manager
        .getRepository(UserEntity)
        .createQueryBuilder('u')
        .addSelect('u.passwordHash')
        .where('u.id = :id', { id: actor.id })
        .getOneOrFail();
      const others = await manager.getRepository(UserIdentityEntity).countBy({ userId: actor.id });
      if (!user.passwordHash && others <= 1) {
        throw new ConflictException('This is your only way to sign in. Set a password before unlinking it.');
      }
      await manager.getRepository(UserIdentityEntity).delete({ id: identity.id });
      await this.audit.record(
        {
          action: 'auth:identity-unlink',
          outcome: 'success',
          actorId: actor.id,
          resourceType: 'users',
          resourceId: actor.id,
          details: { provider: identity.provider, identityId: identity.id },
        },
        manager,
      );
    });
  }
}
