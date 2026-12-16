import { z } from 'zod';
import { SESSION_DEVICE_TYPES, SESSION_END_REASONS } from '../entities/user-session.entity.js';
import { SESSION_STATUSES } from './session-status.js';

export const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,36}$/, 'must be a session id');

export const listSessionsQuerySchema = z.strictObject({
  include: z.enum(['ended']).optional().describe('`ended` adds the sessions that ended within the retention window (30 days by default), newest first'),
  cursor: z.string().min(1).max(200).optional().describe('Opaque; the nextCursor of the previous page. Pages hold ended sessions only.'),
  limit: z.coerce.number().int().min(1).max(50).default(20).describe('Page size for ended sessions'),
});
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const heartbeatSchema = z
  .strictObject({ active: z.boolean().describe('There was pointer, keyboard or touch input since the previous heartbeat') })
  .meta({ id: 'SessionHeartbeatRequest' });

const location = z.object({
  country: z.string().nullable().describe('ISO 3166-1 alpha-2'),
  countryName: z.string().nullable(),
  region: z.string().nullable(),
  city: z.string().nullable(),
  label: z.string().describe('Ready to show, e.g. "Manila, Metro Manila, Philippines" or "Local network"'),
});

const sessionApp = z.object({
  clientId: z.string(),
  name: z.string().describe('The app\'s current name, or "An app that was removed"'),
  serverSide: z.boolean().describe('The app signs in from its own server, so browser, system and place of the session are the server\'s and are not worth showing'),
  removed: z.boolean().describe('The app no longer exists'),
});

export const sessionSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    current: z.boolean().describe('The session of the access token that made the request'),
    status: z.enum(SESSION_STATUSES).describe('Derived when read: active, idle, offline, terminated or expired'),
    endReason: z.enum(SESSION_END_REASONS).nullable(),
    label: z.string().describe('"Chrome on Windows"'),
    browser: z.string(),
    os: z.string(),
    deviceType: z.enum(SESSION_DEVICE_TYPES),
    ip: z.string().nullable().describe('Latest IP address'),
    ipFirst: z.string().nullable(),
    location: location.nullable().describe('Approximate; null when unknown'),
    authMethod: z.string().describe('password, google, facebook, or sso for a session that predates tracking'),
    mfaMethod: z.string().nullable().describe('sms, email, totp, backup, approve, passkey or inapp'),
    app: sessionApp.nullable().describe('The single sign-on app this session was issued to; null for a sign-in to this server'),
    createdAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime(),
    lastActiveAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    endedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Session' });

export const sessionListSchema = z
  .object({
    items: z.array(sessionSchema).describe('The current session first, then the others by last seen; ended sessions follow when requested'),
    nextCursor: z.string().nullable(),
    serverTime: z.iso.datetime().describe('Use it to tick relative times without clock drift'),
  })
  .meta({ id: 'SessionList' });

export const revokeOthersResultSchema = z.object({ revoked: z.number().int() }).meta({ id: 'RevokeOtherSessionsResult' });
