import { describe, expect, it } from 'vitest'
import { dayEnd, dayHeading, dayKey, dayStart, groupByDay, keptFor, legacyAuditRedirect, outcomeLabel, retentionSentence, targetIcon, whereText } from '../../app/utils/audit-trail'

const NOON = new Date(2026, 11, 15, 12, 0, 0).getTime()
const at = (day: number, hour = 9, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString()

describe('grouping the audit trail by day', () => {
  it('names today, yesterday and older days', () => {
    expect(dayHeading(at(15), NOON)).toBe('Today')
    expect(dayHeading(at(14, 23, 59), NOON)).toBe('Yesterday')
    expect(dayHeading(at(10), NOON)).toBe('Thursday, December 10, 2026')
  })

  it('keeps the order it is given and starts a group when the day changes', () => {
    const items = [
      { id: 'a', at: at(15, 11) },
      { id: 'b', at: at(15, 9) },
      { id: 'c', at: at(14, 22) },
      { id: 'd', at: at(10, 8) }
    ]
    const groups = groupByDay(items, NOON)
    expect(groups.map(g => [g.label, g.items.map(i => i.id)])).toEqual([
      ['Today', ['a', 'b']],
      ['Yesterday', ['c']],
      ['Thursday, December 10, 2026', ['d']]
    ])
    expect(groups[0]!.key).toBe(dayKey(at(15)))
  })

  it('skips an entry with no usable time and handles an empty list', () => {
    expect(groupByDay([], NOON)).toEqual([])
    expect(groupByDay([{ at: 'not a date' }], NOON)).toEqual([])
  })
})

describe('retention wording', () => {
  it('says how long entries are kept, in plain words', () => {
    expect(retentionSentence(365)).toBe('Entries older than 365 days are deleted automatically.')
    expect(retentionSentence(90, 'Security events')).toBe('Security events older than 90 days are deleted automatically.')
    expect(retentionSentence(1)).toBe('Entries older than 1 day are deleted automatically.')
    expect(retentionSentence(0)).toBe('Entries are kept forever.')
    expect(retentionSentence(0, 'Changes')).toBe('Changes are kept forever.')
  })

  it('says nothing until the number is known', () => {
    expect(retentionSentence(null)).toBe('')
    expect(retentionSentence(undefined)).toBe('')
    expect(keptFor(0)).toBe('forever')
  })
})

describe('small helpers', () => {
  it('gives a plain label to an outcome and an icon to a kind of thing', () => {
    expect(outcomeLabel('denied')).toBe('Not allowed')
    expect(outcomeLabel('failure')).toBe('Did not work')
    expect(targetIcon('users')).toBe('i-lucide-user')
    expect(targetIcon(null)).toBe('i-lucide-scroll-text')
  })

  it('puts the device before the network address, and leaves out what is missing', () => {
    expect(whereText({ device: 'Chrome on Windows', ip: '203.0.113.7' })).toBe('Chrome on Windows · 203.0.113.7')
    expect(whereText({ device: null, ip: '203.0.113.7' })).toBe('203.0.113.7')
    expect(whereText({ device: null, ip: null })).toBe('')
  })

  it('turns a typed day into the start and the end of that day', () => {
    expect(new Date(dayStart('2026-12-15')!).getHours()).toBe(0)
    const end = new Date(dayEnd('2026-12-15')!)
    expect([end.getHours(), end.getMinutes()]).toEqual([23, 59])
    expect(dayStart('')).toBeUndefined()
    expect(dayEnd('nope')).toBeUndefined()
  })
})

describe('links to the pages that moved', () => {
  it('leaves current links alone', () => {
    expect(legacyAuditRedirect('/audit-trail', {})).toBeNull()
    expect(legacyAuditRedirect('/audit-trail', { person: 'maria' })).toBeNull()
    expect(legacyAuditRedirect('/audit-logs', {})).toBeNull()
    expect(legacyAuditRedirect('/audit-logs', { actorId: 'x' })).toBeNull()
    expect(legacyAuditRedirect('/request-logs', { method: 'GET' })).toBeNull()
    expect(legacyAuditRedirect('/users', { method: 'GET' })).toBeNull()
  })

  it('sends an old request log link, with its filters, to the request logs', () => {
    expect(legacyAuditRedirect('/audit-logs', { statusClass: '5xx', method: 'GET' })).toBe('/request-logs?statusClass=5xx&method=GET')
    expect(legacyAuditRedirect('/audit-logs/', { path: '/api/v1/users' })).toBe('/request-logs?path=%2Fapi%2Fv1%2Fusers')
  })

  it('sends an old technical event link, with its filters, to the audit logs', () => {
    expect(legacyAuditRedirect('/audit-trail', { resourceType: 'users', action: 'users:update' })).toBe('/audit-logs?resourceType=users&action=users%3Aupdate')
    expect(legacyAuditRedirect('/audit-trail', { requestId: ['a', 'b'] })).toBe('/audit-logs?requestId=a&requestId=b')
  })
})
