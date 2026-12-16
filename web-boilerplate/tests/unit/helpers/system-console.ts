/** Inputs and endpoints of the system console operations, shared by the registry tests. */
const id = '0b1c2d3e-0000-4000-8000-000000000000'

export const SYSTEM_SAMPLES = {
  'system.status': {},
  'system.config': { service: 'api' },
  'system.configChange': { service: 'api', reason: 'Raise the pool', changes: [{ key: 'DB_POOL_SIZE', value: '20' }, { key: 'LOG_JSON', value: null }] },
  'system.versions': { service: 'web', status: 'pending', before: 10, limit: 20 },
  'system.version': { id },
  'system.versionDiff': { id, against: 'current' },
  'system.versionRestore': { id, reason: 'Back to the last good one' },
  'system.versionApprove': { id },
  'system.versionReject': { id, reason: 'Not now' },
  'system.instances': { service: 'api' },
  'system.restart': { service: 'api', mode: 'single', instanceId: id, reason: 'Pick up the pool size' },
  'system.activities': { page: 2, limit: 20, status: 'scheduled', type: 'maintenance', from: '2026-12-20T00:00:00Z', to: '2026-12-31T00:00:00Z', order: 'asc' },
  'system.activity': { id },
  'system.activityPreview': { type: 'update', title: 'Release 1.2', startsAt: '2026-12-20T14:00:00.000Z', endsAt: '2026-12-20T14:15:00.000Z', timezone: 'Asia/Manila', audience: 'all', impact: 'unavailable', channels: ['email'], reminders: [60, 15] },
  'system.activityCreate': { type: 'feature_downtime', title: 'Facebook sign-in off', startsAt: '2026-12-20T14:00:00.000Z', endsAt: '2026-12-20T15:00:00.000Z', payload: { features: ['auth.social.facebook'] }, audience: ['admin'], message: 'Use Google instead.' },
  'system.activityUpdate': { id, title: 'Moved to Friday', startsAt: '2026-12-22T14:00:00.000Z', payload: { mode: 'all' } },
  'system.activityCancel': { id, reason: 'No longer needed' },
  'system.activityApprove': { id }
} as const
