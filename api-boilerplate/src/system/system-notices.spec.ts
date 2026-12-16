import type { AuditEvent } from '../audit/audit-event.js';
import { consoleNotice } from './system-notices.js';

const event = (action: string, details: Record<string, unknown>): AuditEvent => ({
  id: 'e1',
  action,
  outcome: 'success',
  actorId: 'a1',
  resourceType: 'system',
  resourceId: 'r1',
  details,
  ip: null,
  userAgent: null,
  requestId: null,
  createdAt: new Date('2026-12-15T10:00:00Z'),
  transactional: false,
});

describe('consoleNotice', () => {
  it('tells developers which keys changed and why, never a value', () => {
    const notice = consoleNotice(event('system:config-change', { service: 'api', version: 4, reason: 'Raise the limit', changes: [{ key: 'LOGIN_MAX_ATTEMPTS', secret: false, from: '5', to: '9' }, { key: 'METRICS_TOKEN', secret: true, from: null, to: 'ab12cd34' }] }), 'Ada Lovelace')!;
    expect(notice.audience).toEqual(['developer']);
    expect(notice.body).toContain('Ada Lovelace changed the api configuration (version 4): LOGIN_MAX_ATTEMPTS, METRICS_TOKEN.');
    expect(notice.body).toContain('Raise the limit');
    expect(JSON.stringify(notice)).not.toContain('ab12cd34');
    expect(notice.category).toBe('system');
  });

  it.each([
    ['system:config-restore', 'Configuration changed'],
    ['system:config-propose', 'A configuration change needs approval'],
    ['system:config-approve', 'A configuration change was approved'],
    ['system:restart', 'A restart was requested'],
    ['system:restart-stalled', 'A rolling restart was stopped'],
  ])('words %s', (action, title) => {
    expect(consoleNotice(event(action, { service: 'api', mode: 'rolling', reason: 'Because' }), 'Ada')?.title).toBe(title);
  });

  it('ignores other events', () => {
    expect(consoleNotice(event('users:update', {}), 'Ada')).toBeNull();
  });

  it('copes with an unknown actor and missing details', () => {
    expect(consoleNotice({ ...event('system:restart', {}), details: null }, '')?.body).toContain('Someone asked for');
  });
});
