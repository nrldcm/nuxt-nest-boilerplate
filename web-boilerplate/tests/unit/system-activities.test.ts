import { describe, expect, it } from 'vitest'
import { opAccess, opSchemas, type OpName } from '../../shared/rpc/contract'
import type { OpContext } from '../../server/rpc/context'
import { handlers } from '../../server/rpc/registry'
import type { ScheduledActivity } from '../../shared/types/schedule'
import {
  activityProblem, activityWhen, approvalState, approvalText, buildBody, buildPatch, cancelReasonIssue, emptyForm, formFromActivity, formIssues, isoToZoned,
  mergeActivities, reminderLabel, resultText, timeEcho, zonedToIso, zoneLabel
} from '../../app/utils/system-activities'
import { bannerText, visibleBanners } from '../../app/utils/maintenance'
import { hasNewVersion, versionLabel } from '../../app/utils/whats-new'
import { makeContext } from './helpers/op-context'
import { SYSTEM_SAMPLES } from './helpers/system-console'

const id = '0b1c2d3e-0000-4000-8000-000000000000'
const NOW = Date.parse('2026-12-14T00:00:00Z')

type AnyHandler = (ctx: OpContext, input: unknown) => Promise<unknown>
async function run(name: OpName, input: unknown) {
  const { ctx, calls } = makeContext()
  await (handlers[name] as AnyHandler)(ctx, opSchemas[name].parse(input))
  return calls
}

function activity(patch: Partial<ScheduledActivity> = {}): ScheduledActivity {
  return {
    id, type: 'update', title: 'Release 1.2', startsAt: '2026-12-20T14:00:00.000Z', endsAt: '2026-12-20T14:15:00.000Z', timezone: 'Asia/Manila', payload: {},
    audience: 'all', impact: 'unavailable', affected: [], message: null, channels: [], reminders: [1440, 60, 15], status: 'scheduled', requiresApproval: false,
    approvedBy: null, createdBy: { id: 'u1', name: 'Ana' }, cancelledReason: null, revision: 1, executedAt: null, startedAt: null, endedAt: null, result: null,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch
  }
}

function filled(patch: Record<string, unknown> = {}) {
  return { ...emptyForm('Asia/Manila'), title: 'Release 1.2', startsAt: '2026-12-20T22:00', ...patch }
}

describe('planned activity operations', () => {
  it('are for people with the schedule permission, and write with step-up', async () => {
    for (const name of Object.keys(SYSTEM_SAMPLES).filter(key => key.startsWith('system.activit')) as OpName[]) expect(opAccess[name]).toBe('system:schedule')
    const rows = [
      ['system.activities', 'GET', '/api/v1/system/activities', undefined],
      ['system.activity', 'GET', `/api/v1/system/activities/${id}`, undefined],
      ['system.activityPreview', 'POST', '/api/v1/system/activities/preview', undefined],
      ['system.activityCreate', 'POST', '/api/v1/system/activities', 'sensitive'],
      ['system.activityUpdate', 'PATCH', `/api/v1/system/activities/${id}`, 'sensitive'],
      ['system.activityCancel', 'POST', `/api/v1/system/activities/${id}/cancel`, 'sensitive'],
      ['system.activityApprove', 'POST', `/api/v1/system/activities/${id}/approve`, 'sensitive']
    ] as const
    for (const [name, method, path, stepUp] of rows) {
      const calls = await run(name, SYSTEM_SAMPLES[name])
      expect(calls, name).toHaveLength(1)
      expect(calls[0], name).toMatchObject({ method, path, via: 'api' })
      expect(calls[0]!.stepUp, name).toBe(stepUp)
    }
  })

  it('keeps the id out of the body of an update, and sends only the reason to cancel', async () => {
    expect((await run('system.activityUpdate', { id, title: 'New name' }))[0]!.body).toEqual({ title: 'New name' })
    expect((await run('system.activityCancel', { id, reason: '  Not needed  ' }))[0]!.body).toEqual({ reason: 'Not needed' })
  })

  it('refuses what the API would, before it is asked', () => {
    const base = SYSTEM_SAMPLES['system.activityPreview']
    const bad = (input: unknown, name: OpName = 'system.activityCreate') => expect(opSchemas[name].safeParse(input).success).toBe(false)
    bad({ ...base, title: 'ab' })
    bad({ ...base, timezone: 'Mars/Olympus' })
    bad({ ...base, startsAt: 'tomorrow' })
    bad({ ...base, channels: ['pigeon'] })
    bad({ ...base, reminders: [0] })
    bad({ ...base, payload: { features: ['x'] } })
    bad({ type: 'feature_downtime', title: 'Off for a while', startsAt: base.startsAt, payload: { features: [] } })
    bad({ id, reason: 'no' }, 'system.activityCancel')
    bad({ id }, 'system.activityUpdate')
    bad({ id: '../x' }, 'system.activity')
  })
})

describe('time zones', () => {
  it('reads a typed time as the clock of the chosen zone', () => {
    expect(zonedToIso('2026-12-20T22:00', 'Asia/Manila')).toBe('2026-12-20T14:00:00.000Z')
    expect(zonedToIso('2026-12-20T22:00', 'UTC')).toBe('2026-12-20T22:00:00.000Z')
    expect(zonedToIso('2026-12-20T09:00', 'America/New_York')).toBe('2026-12-20T14:00:00.000Z')
  })

  it('follows summer time', () => {
    expect(zonedToIso('2026-07-01T09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z')
  })

  it('goes back to the same clock time', () => {
    for (const zone of ['Asia/Manila', 'America/New_York', 'Europe/London', 'UTC']) {
      expect(isoToZoned(zonedToIso('2026-12-20T22:30', zone), zone)).toBe('2026-12-20T22:30')
    }
  })

  it('refuses what is not a time', () => {
    expect(zonedToIso('', 'UTC')).toBeNull()
    expect(zonedToIso('2026-02-31T10:00', 'UTC')).toBeNull()
    expect(zonedToIso('2026-12-20T22:00', 'Mars/Olympus')).toBeNull()
  })

  it('says it in plain words, in the zone of the activity', () => {
    expect(zoneLabel('Asia/Manila')).toBe('Manila time')
    expect(zoneLabel('America/New_York')).toBe('New York time')
    expect(activityWhen(activity())).toBe('Sun, Dec 20, 10:00 PM to 10:15 PM (Manila time)')
    expect(timeEcho('2026-12-20T22:00', 'Asia/Manila', 'UTC')).toBe('Sun, Dec 20, 10:00 PM (Manila time), which is Sun, Dec 20, 2:00 PM for you')
    expect(timeEcho('2026-12-20T22:00', 'Asia/Manila', 'Asia/Manila')).toBe('Sun, Dec 20, 10:00 PM (Manila time)')
  })

  it('sends the start as the moment in the chosen zone, and the zone with it', () => {
    const body = buildBody(filled())!
    expect(body).toMatchObject({ type: 'update', startsAt: '2026-12-20T14:00:00.000Z', timezone: 'Asia/Manila' })
    const other = buildBody(filled({ timezone: 'UTC' }))!
    expect(other.startsAt).toBe('2026-12-20T22:00:00.000Z')
  })
})

describe('activity form checks', () => {
  it('is fine when it is complete and in the future', () => {
    expect(formIssues(filled(), NOW)).toEqual({})
  })

  it('asks for a name and a start, in plain words', () => {
    const issues = formIssues(emptyForm('UTC'), NOW)
    expect(issues.title).toBe('Give it a name of at least 3 characters.')
    expect(issues.startsAt).toBe('Choose when it starts.')
  })

  it('refuses a start in the past or more than a year away, but not an unchanged start when editing', () => {
    expect(formIssues(filled({ startsAt: '2026-12-13T10:00' }), NOW).startsAt).toBe('The start must be in the future.')
    expect(formIssues(filled({ startsAt: '2028-01-01T10:00' }), NOW).startsAt).toBe('The start can be at most a year from now.')
    const past = filled({ startsAt: '2026-12-13T10:00' })
    expect(formIssues(past, NOW, { originalStartsAt: zonedToIso('2026-12-13T10:00', 'Asia/Manila')! })).toEqual({})
  })

  it('needs an end for maintenance and turning features off, after the start, within 14 days', () => {
    expect(formIssues(filled({ type: 'maintenance' }), NOW).endsAt).toBe('Choose when it ends.')
    expect(formIssues(filled({ type: 'maintenance', endsAt: '2026-12-20T21:00' }), NOW).endsAt).toBe('The end must be after the start.')
    expect(formIssues(filled({ type: 'maintenance', endsAt: '2027-01-20T21:00' }), NOW).endsAt).toBe('It cannot last longer than 14 days.')
    expect(formIssues(filled({ type: 'maintenance', endsAt: '2026-12-20T23:00' }), NOW)).toEqual({})
    expect(formIssues(filled({ hasEnd: true }), NOW).endsAt).toBe('Choose when it ends.')
  })

  it('needs features, a settings version and roles where they matter', () => {
    expect(formIssues(filled({ type: 'feature_downtime', endsAt: '2026-12-20T23:00' }), NOW).features).toBeDefined()
    expect(formIssues(filled({ type: 'config_change' }), NOW).version).toBeDefined()
    expect(formIssues(filled({ type: 'config_change', version: 4 }), NOW).version).toBeUndefined()
    expect(formIssues(filled({ audience: 'roles' }), NOW).roles).toBeDefined()
  })

  it('builds the request for each kind, and leaves out what was not chosen', () => {
    expect(buildBody(filled())).toEqual({
      type: 'update', title: 'Release 1.2', startsAt: '2026-12-20T14:00:00.000Z', timezone: 'Asia/Manila', audience: 'all', affected: [], channels: [], reminders: [1440, 60, 15], payload: {}
    })
    const full = buildBody(filled({
      type: 'feature_downtime', endsAt: '2026-12-20T23:00', features: ['auth.social.facebook'], impact: 'partial', message: ' Use Google. ', email: true, sms: true, audience: 'roles', roles: ['admin'], reminders: [15, 60]
    }))
    expect(full).toMatchObject({
      endsAt: '2026-12-20T15:00:00.000Z', impact: 'partial', message: 'Use Google.', channels: ['email', 'sms'], audience: ['admin'], reminders: [60, 15], payload: { features: ['auth.social.facebook'] }
    })
    expect(opSchemas['system.activityCreate'].safeParse(full).success).toBe(true)
  })

  it('sends only what changed when editing, and nothing when nothing did', () => {
    const saved = activity({ endsAt: null, impact: 'unavailable' })
    const same = formFromActivity(saved)
    expect(buildPatch(same, saved)).toBeNull()
    expect(buildPatch({ ...same, title: 'Release 1.3' }, saved)).toEqual({ title: 'Release 1.3' })
    expect(buildPatch({ ...same, startsAt: '2026-12-21T22:00' }, saved)).toEqual({ startsAt: '2026-12-21T14:00:00.000Z' })
    expect(buildPatch({ ...same, message: 'Hello', email: true, impact: 'slow' }, saved)).toEqual({ message: 'Hello', channels: ['email'], impact: 'slow' })
    expect(buildPatch({ ...same, hasEnd: true, endsAt: '2026-12-20T23:00' }, saved)).toEqual({ endsAt: '2026-12-20T15:00:00.000Z' })
    const feature = activity({ type: 'feature_downtime', payload: { features: ['auth.social.facebook'] }, impact: 'partial' })
    expect(buildPatch({ ...formFromActivity(feature), features: ['auth.social.facebook', 'auth.signup'] }, feature)).toEqual({ payload: { features: ['auth.social.facebook', 'auth.signup'] } })
  })
})

describe('activity lists and states', () => {
  it('merges lists by start time', () => {
    const a = activity({ id: 'a', startsAt: '2026-12-21T00:00:00.000Z' })
    const b = activity({ id: 'b', startsAt: '2026-12-19T00:00:00.000Z' })
    const page = (items: ScheduledActivity[]) => ({ items, page: 1, limit: 20, total: items.length, totalPages: 1 })
    expect(mergeActivities([page([a]), page([b]), null], 'asc', 10).map(item => item.id)).toEqual(['b', 'a'])
    expect(mergeActivities([page([a]), page([b])], 'desc', 1).map(item => item.id)).toEqual(['a'])
  })

  it('lets a second person approve, never the author', () => {
    const waiting = activity({ requiresApproval: true })
    expect(approvalState(waiting, 'u2')).toBe('can_approve')
    expect(approvalState(waiting, 'u1')).toBe('waiting_for_other')
    expect(approvalState(activity({ requiresApproval: true, approvedBy: { id: 'u2', name: 'Ben' } }), 'u1')).toBe('approved')
    expect(approvalState(activity(), 'u2')).toBe('none')
    expect(approvalText(waiting, 'u1')).toContain('cannot approve your own')
  })

  it('describes what happened in plain words', () => {
    expect(resultText(activity({ status: 'cancelled', cancelledReason: 'Moved to January' }))).toBe('Cancelled: Moved to January')
    expect(resultText(activity({ status: 'completed', result: { outcome: 'maintenance-off' } }))).toBe('Maintenance mode was turned off.')
    expect(resultText(activity({ status: 'failed', result: { outcome: 'failed', reason: 'missed' } }))).toBe('It did not run.')
    expect(reminderLabel(1440)).toBe('1 day before')
    expect(reminderLabel(90)).toBe('90 minutes before')
  })

  it('turns the API codes into plain problems', () => {
    expect(activityProblem({ errorCode: 'starts_in_past', message: 'x', status: 400 })).toContain('Choose a time in the future')
    expect(activityProblem({ errorCode: 'self_approval', message: 'x', status: 403 })).toContain('Ask another developer')
    expect(activityProblem({ errorCode: undefined, message: 'Plain text', status: 400 })).toBe('Plain text')
    expect(activityProblem({ errorCode: 'schedule_unavailable', message: 'x', status: 503 })).toContain('not set up')
    expect(cancelReasonIssue('no')).not.toBeNull()
    expect(cancelReasonIssue('Moved to January')).toBeNull()
  })
})

describe('banner text', () => {
  const at = Date.parse('2026-12-14T12:00:00Z')
  const item = (patch: Record<string, unknown>) => ({
    id: 'a1', kind: 'update' as const, title: 'Planned update', message: 'The app may be unavailable for about 15 minutes.', startsAt: '2026-12-20T14:00:00.000Z', endsAt: null,
    timezone: 'Asia/Manila', impact: 'unavailable' as const, status: 'scheduled' as const, ...patch
  })

  it('uses the words from the API and the time in the zone of the activity', () => {
    const [banner] = visibleBanners([item({})], {}, at)
    expect(bannerText(banner!, at)).toBe('Planned update on Sun, Dec 20, 10:00 PM. The app may be unavailable for about 15 minutes.')
  })

  it('does not repeat "in progress" while it runs', () => {
    const [banner] = visibleBanners([item({ status: 'in_progress', title: 'Update in progress', message: 'The app may be unavailable until 10:15 PM.', startsAt: '2026-12-14T11:00:00.000Z' })], {}, at)
    expect(bannerText(banner!, at)).toBe('Update in progress. The app may be unavailable until 10:15 PM.')
  })

  it('counts down in the last hour', () => {
    const [banner] = visibleBanners([item({ startsAt: '2026-12-14T12:30:00.000Z' })], {}, at)
    expect(bannerText(banner!, at)).toBe('Planned update in 30 min. The app may be unavailable for about 15 minutes.')
  })
})

describe('what is new', () => {
  it('shows the dot until the page of this version was opened', () => {
    expect(hasNewVersion('1.0.0', null)).toBe(true)
    expect(hasNewVersion('1.1.0', '1.0.0')).toBe(true)
    expect(hasNewVersion('1.0.0', '1.0.0')).toBe(false)
    expect(versionLabel('1.0.0')).toBe('v1.0.0')
    expect(versionLabel('v2.0.0')).toBe('v2.0.0')
    expect(versionLabel('')).toBe('')
  })
})

describe('what is new content', () => {
  it('speaks to the people who use the dashboard, with no technical words', async () => {
    const { WHATS_NEW, latestRelease } = await import('../../app/data/whats-new')
    const release = latestRelease()!
    expect(release.version).toBe('1.0.0')
    const text = JSON.stringify(WHATS_NEW).toLowerCase()
    for (const wanted of ['google', 'two-step', 'trusted', 'notification', 'maintenance']) expect(text).toContain(wanted)
    for (const word of ['jwt', 'aes', 'encrypt', 'uuid', 'api ', 'token', 'rpc', 'database', 'oauth', 'migration']) expect(text, word).not.toContain(word)
  })
})
