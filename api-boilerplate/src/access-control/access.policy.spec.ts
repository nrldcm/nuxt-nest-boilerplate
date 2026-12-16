import type { AuthUser } from '../auth/auth-user.js';
import type { AccessControlService, AccessDecision } from './access-control.service.js';
import { AccessPolicy } from './access.policy.js';

function policyWith(allowed: boolean) {
  const decide = vi.fn(async (): Promise<AccessDecision> => ({
    allowed,
    reason: allowed ? 'granted' : 'no-matching-grant',
    conditional: false,
    grantedBy: [],
    deniedBy: [],
    fields: null,
  }));
  return { policy: new AccessPolicy({ decide } as unknown as AccessControlService), decide };
}

describe('AccessPolicy', () => {
  const user = { id: 'u1' } as AuthUser;

  it('refuses anonymous callers without consulting the PDP', async () => {
    const { policy, decide } = policyWith(true);
    expect(await policy.perform(null, 'users:read')).toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });

  it('returns the route-level decision of the PDP', async () => {
    const allowed = policyWith(true);
    expect(await allowed.policy.perform(user, 'users:read')).toBe(true);
    expect(allowed.decide).toHaveBeenCalledWith(user, 'users:read');

    const denied = policyWith(false);
    expect(await denied.policy.perform(user, 'users:delete')).toBe(false);
  });

  describe('performAny', () => {
    it('refuses anonymous callers', async () => {
      const { policy, decide } = policyWith(true);
      expect(await policy.performAny(null, ['users:create', 'users:assign-roles'])).toBe(false);
      expect(decide).not.toHaveBeenCalled();
    });

    it('allows when one of the actions is allowed, and stops at the first', async () => {
      const { policy, decide } = policyWith(true);
      expect(await policy.performAny(user, ['users:create', 'users:assign-roles'])).toBe(true);
      expect(decide).toHaveBeenCalledTimes(1);
    });

    it('refuses with 403 semantics when none of the actions is allowed', async () => {
      const { policy, decide } = policyWith(false);
      expect(await policy.performAny(user, ['users:create', 'users:assign-roles'])).toBe(false);
      expect(decide).toHaveBeenCalledTimes(2);
    });
  });
});
