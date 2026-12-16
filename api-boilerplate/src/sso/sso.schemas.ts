import { z } from 'zod';
import { descriptionSchema, isoDate } from '../common/validation.js';
import { SSO_CLIENT_TYPES } from './entities/sso.entities.js';
import { SSO_SCOPES } from './sso-protocol.js';

const uriList = z.array(z.string().trim().min(1).max(1024)).max(20);

const clientName = descriptionSchema(100).pipe(z.string().min(1, 'is required'));

export const createSsoClientSchema = z
  .strictObject({
    name: clientName,
    type: z.enum(SSO_CLIENT_TYPES).describe('confidential: a server that keeps a secret. public: a SPA or mobile app, PKCE only'),
    redirectUris: uriList.min(1).describe('Exact callback URLs; no wildcards, no fragments'),
    postLogoutRedirectUris: uriList.default([]),
    allowedScopes: z
      .array(z.enum(SSO_SCOPES))
      .min(1)
      .default(['openid', 'profile', 'email'])
      .refine((scopes) => scopes.includes('openid'), 'must include openid'),
    enabled: z.boolean().default(true),
  })
  .meta({ id: 'CreateSsoClientRequest' });
export type CreateSsoClientInput = z.infer<typeof createSsoClientSchema>;

export const updateSsoClientSchema = z
  .strictObject({
    name: clientName,
    redirectUris: uriList.min(1),
    postLogoutRedirectUris: uriList,
    allowedScopes: z
      .array(z.enum(SSO_SCOPES))
      .min(1)
      .refine((scopes) => scopes.includes('openid'), 'must include openid'),
    enabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'nothing to update')
  .meta({ id: 'UpdateSsoClientRequest' });
export type UpdateSsoClientInput = z.infer<typeof updateSsoClientSchema>;

export const ssoClientSchema = z
  .object({
    id: z.string(),
    clientId: z.string(),
    name: z.string(),
    type: z.enum(SSO_CLIENT_TYPES),
    redirectUris: z.array(z.string()),
    postLogoutRedirectUris: z.array(z.string()),
    allowedScopes: z.array(z.string()),
    enabled: z.boolean(),
    secretRotatedAt: isoDate.nullable(),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
  .meta({ id: 'SsoClient' });
export type SsoClientResponse = z.infer<typeof ssoClientSchema>;

/** What an app with the `notifications` scope may send. The server cleans the text again (plain, no links). */
export const appNotificationSchema = z
  .strictObject({
    to: z.uuid().optional().describe('The `sub` of the person. Defaults to the person the token is for; another person must have signed in to this app before.'),
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(1000),
    severity: z.enum(['info', 'warning']).default('info').describe('Never critical'),
  })
  .meta({ id: 'AppNotificationRequest' });
export type AppNotificationInput = z.infer<typeof appNotificationSchema>;

export const appNotificationResultSchema = z.object({ delivered: z.boolean().describe('False when the person turned off in-app messages from apps') }).meta({ id: 'AppNotificationResult' });

export const ssoClientListSchema = z.array(ssoClientSchema).meta({ id: 'SsoClientList' });

export const ssoClientWithSecretSchema = z
  .object({
    client: ssoClientSchema,
    clientSecret: z.string().nullable().describe('Shown only in this response; null for public clients'),
  })
  .meta({ id: 'SsoClientWithSecret' });

// --- Protocol requests, sent by the BFF that hosts the /oauth2 endpoints ---

const param = (max: number) => z.string().max(max);

/** The query of /oauth2/authorize, as the BFF received it. */
export const authorizeRequestSchema = z
  .strictObject({
    clientId: param(64),
    redirectUri: param(1024),
    responseType: param(64).optional(),
    scope: param(512).optional(),
    state: param(1024).optional(),
    nonce: param(255).optional(),
    codeChallenge: param(128).optional(),
    codeChallengeMethod: param(16).optional(),
    prompt: param(64).optional(),
    maxAge: z.number().int().min(0).max(31_536_000).optional(),
  })
  .meta({ id: 'SsoAuthorizeRequest' });
export type AuthorizeRequest = z.infer<typeof authorizeRequestSchema>;

export const authorizeCheckResponseSchema = z
  .object({
    clientName: z.string(),
    scope: z.string().describe('The granted scopes, space-separated'),
  })
  .meta({ id: 'SsoAuthorizeCheck' });

export const authorizeResponseSchema = z
  .object({ redirectTo: z.string().describe("The client's redirect_uri with code, state and iss") })
  .meta({ id: 'SsoAuthorizeResponse' });

/** The form body of /oauth2/token, plus the client credentials the BFF read from Basic auth or the body. */
export const tokenRequestSchema = z
  .strictObject({
    grantType: param(64),
    clientId: param(64).optional(),
    clientSecret: param(256).optional(),
    code: param(256).optional(),
    redirectUri: param(1024).optional(),
    codeVerifier: param(128).optional(),
    refreshToken: param(512).optional(),
    scope: param(512).optional(),
  })
  .meta({ id: 'SsoTokenRequest' });
export type TokenRequest = z.infer<typeof tokenRequestSchema>;

export const tokenResponseSchema = z
  .object({
    access_token: z.string(),
    token_type: z.literal('Bearer'),
    expires_in: z.number().int(),
    refresh_token: z.string().optional(),
    id_token: z.string().optional(),
    scope: z.string(),
  })
  .meta({ id: 'SsoTokenResponse' });

export const revokeRequestSchema = z
  .strictObject({
    token: param(4096),
    tokenTypeHint: param(32).optional(),
    clientId: param(64).optional(),
    clientSecret: param(256).optional(),
  })
  .meta({ id: 'SsoRevokeRequest' });
export type RevokeRequest = z.infer<typeof revokeRequestSchema>;

export const userinfoRequestSchema = z.strictObject({ accessToken: param(4096) }).meta({ id: 'SsoUserinfoRequest' });

export const endSessionRequestSchema = z
  .strictObject({
    idTokenHint: param(4096).optional(),
    clientId: param(64).optional(),
    postLogoutRedirectUri: param(1024).optional(),
    state: param(1024).optional(),
  })
  .meta({ id: 'SsoEndSessionRequest' });
export type EndSessionRequest = z.infer<typeof endSessionRequestSchema>;

export const endSessionResponseSchema = z
  .object({ redirectTo: z.string().nullable() })
  .meta({ id: 'SsoEndSessionResponse' });
