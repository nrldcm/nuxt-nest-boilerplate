import type { UserStatus } from '../access-control/attributes.js';
import type { Condition } from '../access-control/condition.js';

export const SUPER_ADMIN_ROLE = 'super_admin';

export interface Grant {
  permission: string;
  condition: Condition | null;
  fields: string[] | null;
  role: string;
}

export interface RoleSummary {
  id: string;
  name: string;
  level: number;
}

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  department: string | null;
  status: UserStatus;
  roles: RoleSummary[];
  level: number;
  isSuperAdmin: boolean;
  grants: Grant[];
  mfa: boolean;
  /** Id of the sign-in this access token belongs to (the `sid` claim); step-up tokens are bound to it. */
  sessionId?: string;
  /** Set when the access token was issued to a single sign-on app (its `client_id` claim) rather than to this app. */
  clientId?: string;
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}
