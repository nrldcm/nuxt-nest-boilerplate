import type { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '@nestjs/common';
import type { AuditService } from '../audit/audit.service.js';
import { isAddressAllowed, SystemConsoleGuard } from './console.guard.js';

describe('isAddressAllowed', () => {
  it('allows everyone when there is no allowlist', () => {
    expect(isAddressAllowed([], '203.0.113.9')).toBe(true);
    expect(isAddressAllowed([], undefined)).toBe(true);
  });

  it.each([
    ['10.1.2.3', true],
    ['10.255.255.255', true],
    ['11.0.0.1', false],
    ['192.168.1.5', true],
    ['192.168.2.5', false],
    ['::ffff:10.1.2.3', true],
    ['::ffff:11.1.2.3', false],
    ['2001:db8::1', true],
    ['2001:db9::1', false],
    ['not-an-ip', false],
    ['', false],
  ])('checks %s against the allowlist', (address, expected) => {
    expect(isAddressAllowed(['10.0.0.0/8', '192.168.1.0/24', '2001:db8::/32'], address)).toBe(expected);
  });

  it('refuses a request whose address is unknown', () => {
    expect(isAddressAllowed(['10.0.0.0/8'], undefined)).toBe(false);
  });
});

describe('SystemConsoleGuard', () => {
  const context = (ip: string) => ({ switchToHttp: () => ({ getRequest: () => ({ ip, user: { id: 'u1' } }) }) }) as unknown as ExecutionContext;
  const setup = (allowlist: string[]) => {
    const audit = { record: vi.fn(async () => undefined) };
    const guard = new SystemConsoleGuard({ get: () => allowlist } as unknown as ConfigService<never, true>, audit as unknown as AuditService);
    return { guard, audit };
  };

  it('lets an allowed address through without an audit entry', async () => {
    const { guard, audit } = setup(['10.0.0.0/8']);
    await expect(guard.canActivate(context('10.0.0.7'))).resolves.toBe(true);
    expect(audit.record).not.toHaveBeenCalled();
    expect(guard.restricted).toBe(true);
  });

  it('refuses and audits any other address', async () => {
    const { guard, audit } = setup(['10.0.0.0/8']);
    await expect(guard.canActivate(context('203.0.113.9'))).rejects.toMatchObject({ status: 403 });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'system:console-denied', outcome: 'denied', actorId: 'u1' }));
  });

  it('is not restricted without an allowlist', () => {
    expect(setup([]).guard.restricted).toBe(false);
  });
});
