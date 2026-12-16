import { ACTION_WORDS, buildSummary, displayValue, filterOptions, shortLabel, toChanges, toTrailEntry } from './audit-trail-view.js';
import { isTrailAction } from './audit-classes.js';
import type { AuditTrailEntity } from './entities/audit-trail.entity.js';

function row(overrides: Partial<AuditTrailEntity>): AuditTrailEntity {
  return {
    id: 'e1',
    actorId: 'a1',
    action: 'users:update',
    resourceType: 'users',
    resourceId: 't1',
    outcome: 'success',
    ip: '203.0.113.7',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    requestId: null,
    details: null,
    createdAt: new Date('2026-12-15T09:30:00Z'),
    ...overrides,
  };
}
const nobody = { labels: new Map<string, string>() };

describe('displayValue', () => {
  it('reads values the way a person would', () => {
    expect(displayValue(null)).toBeNull();
    expect(displayValue('')).toBeNull();
    expect(displayValue('active')).toBe('Active');
    expect(displayValue('super_admin')).toBe('Super admin');
    expect(displayValue('Sales')).toBe('Sales');
    expect(displayValue('maria@example.com')).toBe('maria@example.com');
    expect(displayValue(true)).toBe('Yes');
    expect(displayValue(false)).toBe('No');
    expect(displayValue(90)).toBe('90');
    expect(displayValue([])).toBe('None');
    expect(displayValue(['admin', 'support'])).toBe('Admin, Support');
    expect(displayValue('2026-12-15T09:30:00.000Z')).toBe('15 Dec 2026, 09:30 UTC');
  });
});

describe('toTrailEntry', () => {
  it('says only who created what, and lists the values in the table without the empty ones', () => {
    const trail = { actor: 'Super Admin', target: 'Ana Cruz (ana@example.com)', changes: { department: { from: null, to: null }, status: { from: null, to: 'active' } } };
    const entry = toTrailEntry(row({ action: 'users:create', details: { trail } }), nobody);
    expect(entry.summary).toBe("Super Admin created Ana Cruz's account");
    expect(entry.changes.map((c) => c.field)).toEqual(['status']);
  });

  it('reads a retention period in days, and 0 as forever', () => {
    const trail = { actor: 'Super Admin', changes: { 'retention.auditTrailDays': { from: 0, to: 365 } } };
    const [change] = toTrailEntry(row({ action: 'settings:update', resourceType: 'settings', details: { key: 'retention', trail } }), nobody).changes;
    expect(change).toMatchObject({ label: 'Keep the audit trail for', from: 'Forever', to: '365 days' });
  });

  it('names the new person in a sign-up, also in older entries that only kept the email', () => {
    const named = toTrailEntry(row({ action: 'users:signup', actorId: null, details: { trail: { target: 'Ana Cruz (ana@example.com)' } } }), nobody);
    expect(named).toMatchObject({ summary: 'Ana Cruz signed up', actor: { id: null, name: 'Ana Cruz' } });
    const older = toTrailEntry(row({ action: 'users:signup', actorId: null, details: { email: 'ana@example.com' } }), nobody);
    expect(older.summary).toBe('ana@example.com signed up');
  });

  it('reads like a sentence with the actor, the target and every change', () => {
    const entry = toTrailEntry(
      row({
        details: {
          trail: {
            actor: 'Juan Dela Cruz',
            target: 'Maria Santos (maria@example.com)',
            changes: { department: { from: 'Sales', to: 'Marketing' }, status: { from: 'active', to: 'suspended' } },
          },
        },
      }),
      nobody,
    );
    expect(entry.summary).toBe("Juan Dela Cruz updated Maria Santos's account: Department Sales → Marketing, Status Active → Suspended");
    expect(entry.actor).toEqual({ id: 'a1', name: 'Juan Dela Cruz' });
    expect(entry.target).toEqual({ type: 'users', typeLabel: 'Account', id: 't1', label: 'Maria Santos (maria@example.com)' });
    expect(entry.changes).toEqual([
      { field: 'department', label: 'Department', from: 'Sales', to: 'Marketing', secret: false },
      { field: 'status', label: 'Status', from: 'Active', to: 'Suspended', secret: false },
    ]);
    expect(entry).toMatchObject({ at: '2026-12-15T09:30:00.000Z', ip: '203.0.113.7', device: 'Chrome on Windows', outcome: 'success', action: 'users:update', actionLabel: 'Account updated' });
  });

  it('still reads right after the person was renamed or deleted, because the label was kept', () => {
    const entry = toTrailEntry(row({ action: 'users:delete', details: { trail: { actor: 'Juan Dela Cruz', target: 'Maria Santos (maria@example.com)' } } }), nobody);
    expect(entry.summary).toBe("Juan Dela Cruz deleted Maria Santos's account");
  });

  it('shows a secret as changed and never as values', () => {
    const entry = toTrailEntry(
      row({ action: 'users:reset-password', details: { trail: { actor: 'Juan', target: 'Maria Santos', changes: { password: '[REDACTED]' as never } } } }),
      nobody,
    );
    expect(entry.changes).toEqual([{ field: 'password', label: 'Password', from: null, to: null, secret: true }]);
    expect(entry.summary).toBe('Juan set a new password for Maria Santos: Password changed');
  });

  it('turns a role list and a switch into plain words', () => {
    const roles = toTrailEntry(row({ action: 'users:assign-roles', details: { trail: { actor: 'Juan', target: 'Maria', changes: { roles: { from: ['user'], to: ['user', 'support'] } } } } }), nobody);
    expect(roles.changes[0]).toMatchObject({ label: 'Roles', from: 'User', to: 'User, Support' });
    const sw = toTrailEntry(
      row({ action: 'settings:feature-switch', resourceType: 'settings', resourceId: 'auth.password', details: { trail: { actor: 'Juan', target: 'Password sign-in', changes: { enabled: { from: 'On', to: 'Off' } } } } }),
      nobody,
    );
    expect(sw.summary).toBe('Juan turned Password sign-in off: Turned on On → Off');
  });

  it('reads older entries without recorded changes from their old details', () => {
    const labels = new Map([
      ['a1', 'Juan Dela Cruz (juan@example.com)'],
      ['t1', 'Maria Santos (maria@example.com)'],
    ]);
    const status = toTrailEntry(row({ action: 'users:manage-status', details: { from: 'active', to: 'suspended' } }), { labels });
    expect(status.summary).toBe("Juan Dela Cruz changed the status of Maria Santos's account: Status Active → Suspended");
    const roles = toTrailEntry(row({ action: 'users:assign-roles', details: { from: ['user'], to: ['admin'] } }), { labels });
    expect(roles.changes).toHaveLength(1);
    const update = toTrailEntry(row({ action: 'users:update', details: { changed: { department: { from: 'Sales', to: 'Marketing' } } } }), { labels });
    expect(update.changes[0]).toMatchObject({ label: 'Department', from: 'Sales', to: 'Marketing' });
    const settings = toTrailEntry(row({ action: 'settings:update', resourceType: 'settings', resourceId: 'signup', details: { key: 'signup', before: { enabled: true }, after: { enabled: false } } }), { labels });
    expect(settings.summary).toContain('Sign-up open to everyone Yes → No');
    expect(settings.target?.label).toBe('Sign-up settings');
  });

  it('says what it does not know instead of showing ids', () => {
    const entry = toTrailEntry(row({ actorId: 'gone', resourceId: 'also-gone' }), nobody);
    expect(entry.summary).toBe("A deleted account updated a deleted account's account");
    expect(JSON.stringify(entry.summary)).not.toContain('gone');
    const system = toTrailEntry(row({ actorId: null, action: 'system:activity-run', resourceType: 'system', details: { trail: { target: 'Database upgrade' } } }), nobody);
    expect(system.summary).toBe('The system started the planned activity Database upgrade');
  });

  it('reads a refused attempt and a failure', () => {
    const base = { details: { trail: { actor: 'Juan', target: 'Maria Santos' } } };
    expect(toTrailEntry(row({ ...base, outcome: 'denied' }), nobody).summary).toBe("Juan was not allowed to update Maria Santos's account");
    expect(toTrailEntry(row({ ...base, outcome: 'failure' }), nobody).summary).toBe("Juan tried to update Maria Santos's account, but it did not work");
  });

  it('reads someone acting on their own account', () => {
    const entry = toTrailEntry(row({ actorId: 't1', details: { trail: { actor: 'Maria Santos', target: 'Maria Santos (maria@example.com)', changes: { firstName: { from: 'Mari', to: 'Maria' } } } } }), nobody);
    expect(entry.summary).toBe('Maria Santos updated their own account: First name Mari → Maria');
  });

  it('falls back to plain words for an action it has no sentence for', () => {
    const entry = toTrailEntry(row({ action: 'audit-logs:read', outcome: 'denied', resourceType: null, resourceId: null, details: { trail: { actor: 'Juan' } } }), nobody);
    expect(entry.summary).toBe('Juan was not allowed to read audit logs');
    expect(entry.target).toBeNull();
  });

  it('leaves out inline changes when there are many or they are long', () => {
    const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`field${i}`, { from: 'a', to: 'b' }]));
    expect(toTrailEntry(row({ details: { trail: { actor: 'Juan', target: 'Maria', changes: many } } }), nobody).summary).toBe("Juan updated Maria's account");
    const long = toTrailEntry(row({ details: { trail: { actor: 'Juan', target: 'Maria', changes: { description: { from: 'x'.repeat(60), to: 'y' } } } } }), nobody);
    expect(long.summary).toBe("Juan updated Maria's account");
    expect(long.changes).toHaveLength(1);
  });

  it('uses the plain name of a system setting instead of its key', () => {
    const changes = toChanges('system:config-change', { AUDIT_TRAIL_RETENTION_DAYS: { from: '365', to: '730' }, JWT_ACCESS_SECRET: '[REDACTED]' as never });
    expect(changes[0]!.label).toMatch(/^Days the audit trail is kept/);
    expect(changes[1]).toMatchObject({ secret: true, from: null, to: null });
  });
});

describe('helpers', () => {
  it('drops the email from a name', () => {
    expect(shortLabel('Maria Santos (maria@example.com)')).toBe('Maria Santos');
    expect(shortLabel('Sales (EMEA)')).toBe('Sales (EMEA)');
  });

  it('builds a sentence for a switch turned on', () => {
    const summary = buildSummary({ action: 'settings:feature-switch', outcome: 'success', actorName: 'Juan', actorId: 'a', target: { type: 'settings', typeLabel: 'Setting', id: null, label: 'Sign-up' }, changes: [{ field: 'enabled', label: 'Turned on', from: 'Off', to: 'On', secret: false }] });
    expect(summary).toBe('Juan turned Sign-up on: Turned on Off → On');
  });

  it('offers only audit trail actions and kinds in the filters', () => {
    const { types, actions } = filterOptions();
    expect(actions.every((a) => isTrailAction(a.value))).toBe(true);
    expect(actions.find((a) => a.value === 'users:update')).toEqual({ value: 'users:update', label: 'Account updated', type: 'users' });
    expect(types.map((t) => t.value)).toEqual(expect.arrayContaining(['users', 'roles', 'policies', 'settings', 'sso-clients', 'system']));
    expect(types.find((t) => t.value === 'users')!.label).toBe('Account');
  });

  it('has a sentence for every action it lists, with no placeholder left over', () => {
    for (const [action, words] of Object.entries(ACTION_WORDS)) {
      const text = buildSummary({ action, outcome: 'success', actorName: 'Juan', actorId: 'a', target: { type: 'users', typeLabel: 'Account', id: 't', label: 'Maria' }, changes: [] });
      expect(text, action).not.toMatch(/[{}]/);
      expect(words.label.length).toBeGreaterThan(0);
    }
  });
});
