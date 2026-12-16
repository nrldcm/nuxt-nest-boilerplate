import { Subject } from 'rxjs';
import type { ReadReplica } from '../database/read-replica.js';
import type { AuditEvent } from './audit-event.js';
import type { AuditService } from './audit.service.js';
import { RecentWritesListener } from './recent-writes.listener.js';

function setup() {
  const events$ = new Subject<AuditEvent>();
  const preferPrimary = vi.fn();
  const listener = new RecentWritesListener({ events$ } as unknown as AuditService, { preferPrimary } as unknown as ReadReplica);
  listener.onModuleInit();
  const emit = (action: string, outcome = 'success') => events$.next({ action, outcome } as AuditEvent);
  return { listener, preferPrimary, emit };
}

describe('RecentWritesListener', () => {
  it.each(['users:create', 'users:approve', 'roles:update-grants', 'policies:delete'])('prefers the primary after %s', (action) => {
    const { preferPrimary, emit } = setup();
    emit(action);
    expect(preferPrimary).toHaveBeenCalledTimes(1);
  });

  it.each(['users:read', 'policies:simulate', 'auth:login', 'settings:update'])('ignores %s', (action) => {
    const { preferPrimary, emit } = setup();
    emit(action);
    expect(preferPrimary).not.toHaveBeenCalled();
  });

  it('ignores denied and failed changes, and everything after shutdown', () => {
    const { listener, preferPrimary, emit } = setup();
    emit('users:create', 'denied');
    emit('users:create', 'failure');
    listener.onModuleDestroy();
    emit('users:create');
    expect(preferPrimary).not.toHaveBeenCalled();
  });
});
