import { z } from 'zod';
import { OAUTH_PROVIDERS } from './oauth.providers.js';

export const providerParamSchema = z.enum(OAUTH_PROVIDERS);

export const oauthStartSchema = z
  .strictObject({
    redirectUri: z.url().max(2048),
    intent: z.enum(['login', 'link']).default('login'),
  })
  .meta({ id: 'OAuthStartRequest' });
export type OAuthStartInput = z.infer<typeof oauthStartSchema>;

export const oauthCallbackSchema = z
  .strictObject({ code: z.string().min(1).max(2048), state: z.string().min(16).max(256) })
  .meta({ id: 'OAuthCallbackRequest' });
export type OAuthCallbackInput = z.infer<typeof oauthCallbackSchema>;

export const authorizationUrlSchema = z.object({ authorizationUrl: z.string() }).meta({ id: 'OAuthAuthorizationUrl' });

export const oauthProvidersSchema = z
  .object({ providers: z.array(z.enum(OAUTH_PROVIDERS)) })
  .meta({ id: 'OAuthProviders' });

export const identitySchema = z
  .object({
    id: z.string(),
    provider: z.enum(OAUTH_PROVIDERS),
    email: z.string().nullable(),
    emailVerified: z.boolean(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'LinkedIdentity' });
export const identitiesSchema = z.array(identitySchema);
