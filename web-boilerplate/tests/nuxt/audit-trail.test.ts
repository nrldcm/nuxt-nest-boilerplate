import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type DOMWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { AuditTrailChange, AuditTrailFilters, Me, Settings } from '#shared/types/api'
import AuditChangeTable from '~/components/AuditChangeTable.vue'
import AuditTrailEntry from '~/components/AuditTrailEntry.vue'
import RetentionNote from '~/components/RetentionNote.vue'
import AuditTrailPage from '~/pages/audit-trail.vue'
import AuditLogsPage from '~/pages/audit-logs.vue'
import RequestLogsPage from '~/pages/request-logs.vue'
import SettingsRetention from '~/components/settings/Retention.vue'
import DefaultLayout from '~/layouts/default.vue'
import { RpcError } from '~/utils/rpc-error'
import { StepUpCancelled } from '~/composables/useStepUp'

const call = vi.hoisted(() => vi.fn())
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))

mockNuxtImport('createRpcTransport', () => () => ({ call }))
mockNuxtImport('useNotify', () => () => notify)

const NOW = Date.now()
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString()
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()

function entry(id: string, patch: Partial<AuditTrailChange> = {}): AuditTrailChange {
  return {
    id,
    summary: 'Juan Dela Cruz updated Maria Santos\'s account: Department Sales → Marketing, Status Active → Suspended',
    action: 'users:update',
    actionLabel: 'Account updated',
    actor: { id: 'a1', name: 'Juan Dela Cruz' },
    target: { type: 'users', typeLabel: 'Account', id: 't1', label: 'Maria Santos (maria@example.com)' },
    changes: [
      { field: 'department', label: 'Department', from: 'Sales', to: 'Marketing', secret: false },
      { field: 'status', label: 'Status', from: 'Active', to: 'Suspended', secret: false }
    ],
    at: minutesAgo(5),
    ip: '203.0.113.7',
    device: 'Chrome on Windows',
    outcome: 'success',
    ...patch
  }
}

const FILTERS: AuditTrailFilters = {
  types: [{ value: 'users', label: 'Account' }, { value: 'roles', label: 'Role' }],
  actions: [{ value: 'users:update', label: 'Account updated', type: 'users' }, { value: 'roles:create', label: 'Role created', type: 'roles' }],
  retention: { auditTrailDays: 365, auditLogsDays: 90 }
}

function page(items: AuditTrailChange[], total = items.length) {
  return { items, page: 1, limit: 20, total, totalPages: Math.max(1, Math.ceil(total / 20)) }
}

function serve(handlers: Record<string, unknown>) {
  call.mockImplementation(async (op: string) => {
    const value = handlers[op]
    if (value instanceof Error) throw value
    if (typeof value === 'function') return value()
    return value ?? {}
  })
}

async function tick(ms = 500) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await flushPromises()
}

beforeEach(() => {
  clearNuxtData()
  call.mockReset()
  notify.success.mockReset()
  notify.error.mockReset()
})

describe('AuditChangeTable', () => {
  it('shows the old value struck through and the new value highlighted, under plain headings', async () => {
    const wrapper = await mountSuspended(AuditChangeTable, { props: { label: 'Changes to Maria', changes: entry('x').changes } })
    expect(wrapper.find('caption').text()).toBe('Changes to Maria')
    expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['What changed', 'Before', 'After'])
    const [first] = wrapper.findAll('tbody tr')
    expect(first!.find('th[scope="row"]').text()).toBe('Department')
    expect(first!.find('.line-through').text()).toBe('Sales')
    expect(first!.find('.text-success').text()).toBe('Marketing')
  })

  it('says "Not set" for an empty value, and never shows the value of a secret', async () => {
    const wrapper = await mountSuspended(AuditChangeTable, {
      props: {
        label: 'Changes',
        changes: [
          { field: 'department', label: 'Department', from: null, to: 'Sales', secret: false },
          { field: 'password', label: 'Password', from: null, to: null, secret: true }
        ]
      }
    })
    const rows = wrapper.findAll('tbody tr')
    expect(rows[0]!.text()).toContain('Not set')
    expect(rows[1]!.text()).toContain('Changed. The value is never shown.')
    expect(rows[1]!.find('.line-through').exists()).toBe(false)
  })
})

describe('AuditTrailEntry', () => {
  it('reads as a sentence, then who, when (exact on hover) and where, then what changed', async () => {
    const wrapper = await mountSuspended(AuditTrailEntry, { props: { entry: entry('e1'), now: NOW } })
    expect(wrapper.find('p').text()).toContain('Juan Dela Cruz updated Maria Santos\'s account')
    const meta = wrapper.findAll('p')[1]!.text()
    expect(meta).toContain('By Juan Dela Cruz')
    expect(meta).toContain('5 minutes ago')
    expect(meta).toContain('Chrome on Windows · 203.0.113.7')
    expect(wrapper.find('time').attributes('title')).toMatch(/\d{4}/)
    expect(wrapper.find('time').attributes('datetime')).toBe(entry('e1').at)
    expect(wrapper.find('table caption').text()).toBe('Changes to Maria Santos (maria@example.com)')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    expect(wrapper.find('[data-outcome="success"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Not allowed')
  })

  it('has no table when nothing was recorded as changed, as for older entries', async () => {
    const wrapper = await mountSuspended(AuditTrailEntry, { props: { entry: entry('e2', { changes: [], summary: 'Juan Dela Cruz signed in' }) } })
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.text()).toContain('Juan Dela Cruz signed in')
  })

  it('marks a refused attempt with words', async () => {
    const wrapper = await mountSuspended(AuditTrailEntry, { props: { entry: entry('e3', { outcome: 'denied', changes: [] }) } })
    expect(wrapper.text()).toContain('Not allowed')
  })

  it('folds a long list of changes, and unfolds it with a button that says so to screen readers', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ field: `f${i}`, label: `Field ${i}`, from: 'a', to: 'b', secret: false }))
    const wrapper = await mountSuspended(AuditTrailEntry, { props: { entry: entry('e4', { changes: many }), collapseAfter: 4 } })
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)
    const button = wrapper.find('button')
    expect(button.text()).toBe('Show 3 more changes')
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find(`#${button.attributes('aria-controls')}`).exists()).toBe(true)
    await button.trigger('click')
    expect(wrapper.findAll('tbody tr')).toHaveLength(7)
    expect(wrapper.find('button').text()).toBe('Show fewer')
    expect(wrapper.find('button').attributes('aria-expanded')).toBe('true')
  })

  it('does not fold a short list', async () => {
    const wrapper = await mountSuspended(AuditTrailEntry, { props: { entry: entry('e5') } })
    expect(wrapper.find('button').exists()).toBe(false)
  })
})

describe('RetentionNote', () => {
  it('says how long entries are kept, and says nothing until it knows', async () => {
    expect((await mountSuspended(RetentionNote, { props: { days: 365 } })).text()).toBe('Entries older than 365 days are deleted automatically.')
    expect((await mountSuspended(RetentionNote, { props: { days: 0 } })).text()).toBe('Entries are kept forever.')
    expect((await mountSuspended(RetentionNote, { props: { days: undefined } })).text()).toBe('')
  })
})

describe('Audit trail page', () => {
  it('groups entries by day, newest first, with the retention note', async () => {
    serve({
      'auditTrail.changes': page([entry('a', { at: minutesAgo(5) }), entry('b', { at: minutesAgo(30), summary: 'Juan Dela Cruz deleted Pedro Reyes\'s account', changes: [] }), entry('c', { at: daysAgo(1), summary: 'Ana created the role helpdesk' })]),
      'auditTrail.filters': FILTERS
    })
    const wrapper = await mountSuspended(AuditTrailPage)
    await tick()
    const headings = wrapper.findAll('h2').map(h => h.text())
    expect(headings).toEqual(expect.arrayContaining(['Today', 'Yesterday']))
    const sections = wrapper.findAll('section[aria-labelledby]')
    expect(sections).toHaveLength(2)
    expect(sections[0]!.findAll('li').length).toBe(2)
    expect(sections[1]!.text()).toContain('Ana created the role helpdesk')
    expect(wrapper.text()).toContain('Entries older than 365 days are deleted automatically.')
    expect(call).toHaveBeenCalledWith('auditTrail.changes', { page: 1, limit: 20 })
    expect(wrapper.text()).not.toMatch(/users:update|[0-9a-f]{8}-[0-9a-f]{4}-/)
  })

  it('filters by what was typed and chosen, after a short pause', async () => {
    serve({ 'auditTrail.changes': page([entry('a')]), 'auditTrail.filters': FILTERS })
    const wrapper = await mountSuspended(AuditTrailPage)
    await tick()
    await wrapper.find('input[placeholder="Name or email"]').setValue('maria')
    await tick(700)
    expect(call).toHaveBeenLastCalledWith('auditTrail.changes', { page: 1, limit: 20, person: 'maria' })
    const labels = wrapper.findAll('label').map(label => label.text())
    expect(labels).toEqual(expect.arrayContaining(['Person', 'Kind of change', 'What happened', 'Result', 'From', 'Until']))
    expect(wrapper.find('form[role="search"]').exists()).toBe(true)
  })

  it('says when nothing matches, and offers to clear the filters', async () => {
    serve({ 'auditTrail.changes': page([]), 'auditTrail.filters': FILTERS })
    const wrapper = await mountSuspended(AuditTrailPage)
    await tick()
    expect(wrapper.text()).toContain('Nothing has been recorded yet')
    await wrapper.find('input[placeholder="Name or email"]').setValue('zzz')
    await tick(700)
    expect(wrapper.text()).toContain('Nothing matches these filters')
    const clear = wrapper.findAll('button').filter(b => b.text() === 'Clear filters')
    expect(clear.length).toBeGreaterThan(0)
    await clear[0]!.trigger('click')
    await tick(700)
    expect((wrapper.find('input[placeholder="Name or email"]').element as HTMLInputElement).value).toBe('')
  })

  it('shows the problem with Retry when loading fails, and Retry loads again', async () => {
    serve({ 'auditTrail.changes': new RpcError(500, 'Server problem'), 'auditTrail.filters': FILTERS })
    const wrapper = await mountSuspended(AuditTrailPage)
    await tick()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    serve({ 'auditTrail.changes': page([entry('z', { summary: 'Back again' })]), 'auditTrail.filters': FILTERS })
    await wrapper.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await tick(800)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Back again')
  })
})

describe('Audit logs page (the technical event list)', () => {
  it('keeps the raw events, with a new name and the retention of both kinds', async () => {
    serve({
      'auditTrail.list': { items: [{ id: 'r1', actorId: null, action: 'users:update', resourceType: 'users', resourceId: 'x', outcome: 'success', ip: '10.0.0.1', userAgent: null, requestId: null, details: null, createdAt: minutesAgo(3) }], page: 1, limit: 25, total: 1, totalPages: 1 },
      'auditTrail.filters': FILTERS
    })
    const wrapper = await mountSuspended(AuditLogsPage)
    await tick()
    expect(wrapper.find('h1').text()).toBe('Audit logs')
    expect(wrapper.text()).toContain('users:update')
    expect(wrapper.text()).toContain('Security events older than 90 days are deleted automatically.')
    expect(wrapper.text()).toContain('Changes older than 365 days are deleted automatically.')
  })
})

describe('Request logs page', () => {
  it('keeps the HTTP requests under its own name, and says how long they are kept', async () => {
    serve({
      'auditLogs.list': { items: [], page: 1, limit: 25, total: 0, totalPages: 1 },
      'auditLogs.summary': { from: minutesAgo(60), to: minutesAgo(0), total: 0, errorRate: 0, averageDurationMs: 0, maxDurationMs: 0, byStatusClass: [], byStatusCode: [], byMethod: [], topRoutes: [] },
      'auditLogs.retention': { days: 90 }
    })
    const wrapper = await mountSuspended(RequestLogsPage)
    await tick()
    expect(wrapper.find('h1').text()).toBe('Request logs')
    expect(wrapper.text()).toContain('Entries older than 90 days are deleted automatically.')
  })
})

describe('Data retention settings', () => {
  const settings = (retention: Settings['retention']) => ({ retention }) as unknown as Settings

  async function mount(retention = { auditTrailDays: 365, auditLogsDays: 90 }, canEdit = true) {
    return mountSuspended(SettingsRetention, { props: { settings: settings(retention), canEdit } })
  }

  it('shows both periods with the limits in plain words', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Audit trail')
    expect(wrapper.text()).toContain('Audit logs and request logs')
    expect(wrapper.text()).toContain('Between 90 and 3,650 days.')
    expect(wrapper.text()).toContain('Nothing newer than 3 months (90 days) is ever deleted')
    const inputs = wrapper.findAll('input[inputmode], input[role="spinbutton"]')
    expect(inputs.map(i => (i.element as HTMLInputElement).value.replace(/\D/g, ''))).toEqual(['365', '90'])
  })

  it('shows "Keep forever" when the period is 0, and sends 0 when it is turned on', async () => {
    call.mockResolvedValue({ retention: { auditTrailDays: 0, auditLogsDays: 90 } })
    const wrapper = await mount({ auditTrailDays: 365, auditLogsDays: 90 })
    const switches = wrapper.findAll('button[role="switch"]')
    expect(switches).toHaveLength(2)
    expect(switches[0]!.attributes('aria-checked')).toBe('false')
    await switches[0]!.trigger('click')
    await wrapper.find('form').trigger('submit')
    await tick(100)
    expect(call).toHaveBeenCalledWith('settings.updateRetention', { auditTrailDays: 0 })
    expect(notify.success).toHaveBeenCalledWith('Data retention saved')
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('starts with "Keep forever" on when the stored value is 0', async () => {
    const wrapper = await mount({ auditTrailDays: 0, auditLogsDays: 90 })
    expect(wrapper.findAll('button[role="switch"]')[0]!.attributes('aria-checked')).toBe('true')
    expect(wrapper.text()).toContain('Entries are never deleted.')
  })

  it('sends only what changed, and stays quiet when the person cancels the verification', async () => {
    call.mockRejectedValue(new StepUpCancelled())
    const wrapper = await mount()
    const input = wrapper.findAll('input[role="spinbutton"]')[1]!
    await input.setValue('180')
    await input.trigger('change')
    await input.trigger('blur')
    await wrapper.find('form').trigger('submit')
    await tick(100)
    expect(call).toHaveBeenCalledWith('settings.updateRetention', { auditLogsDays: 180 })
    expect(notify.error).not.toHaveBeenCalled()
    expect(notify.success).not.toHaveBeenCalled()
  })

  it('cannot be saved while nothing changed', async () => {
    const wrapper = await mount()
    const save = wrapper.findAll('button').find(b => b.text() === 'Save retention')!
    expect(save.attributes('disabled')).toBeDefined()
    await wrapper.find('form').trigger('submit')
    expect(call).not.toHaveBeenCalled()
  })

  it('shows a problem from the server as it is', async () => {
    call.mockRejectedValue(new RpcError(400, 'Choose between 90 and 3650 days'))
    const wrapper = await mount()
    await wrapper.findAll('button[role="switch"]')[1]!.trigger('click')
    await wrapper.find('form').trigger('submit')
    await tick(100)
    expect(notify.error).toHaveBeenCalled()
  })

  it('is read-only for people who cannot edit settings', async () => {
    const wrapper = await mount(undefined, false)
    expect(wrapper.findAll('button').some(b => b.text() === 'Save retention')).toBe(false)
    expect(wrapper.findAll('button[role="switch"]').every(s => s.attributes('disabled') !== undefined || s.attributes('data-disabled') !== undefined)).toBe(true)
  })
})

// What the layout asks for on its own, besides the pages.
const COUNTS = { inbox: { total: 0, unread: 0, bySeverity: { critical: 0, warning: 0, info: 0 }, byCategory: { security: 0, account: 0, system: 0, app: 0 } }, archived: { total: 0 } }
const QUIET = { 'notifications.counts': COUNTS, 'notifications.list': { items: [], nextCursor: null } }

describe('Sidebar and command palette', () => {
  function signIn(permissions: string[]) {
    useState<Me | null>('me').value = {
      id: 'u1', email: 'a@b.co', firstName: 'A', lastName: 'B', department: null, status: 'active', roles: [], level: 100, isSuperAdmin: false,
      mfaEnabled: false, mfaVerified: false, emailVerified: true, phone: null,
      grants: permissions.map(permission => ({ permission, role: 'test', condition: null, fields: null }))
    } as Me
  }

  const links = (wrapper: Awaited<ReturnType<typeof mountSuspended>>) => wrapper.findAll('nav a').map((a: DOMWrapper<Element>) => [a.text().trim(), a.attributes('href')] as const)

  it('lists Audit trail, Audit logs and Request logs at their own addresses', async () => {
    signIn(['audit-trail:read', 'audit-logs:read'])
    serve(QUIET)
    const wrapper = await mountSuspended(DefaultLayout)
    expect(links(wrapper)).toEqual(expect.arrayContaining([
      ['Audit trail', '/audit-trail'],
      ['Audit logs', '/audit-logs'],
      ['Request logs', '/request-logs']
    ]))
  })

  it('shows only the pages the person may open', async () => {
    signIn(['audit-logs:read'])
    serve(QUIET)
    const wrapper = await mountSuspended(DefaultLayout)
    const names = links(wrapper).map((link: readonly [string, string | undefined]) => link[0])
    expect(names).toContain('Request logs')
    expect(names).not.toContain('Audit trail')
    expect(names).not.toContain('Audit logs')
  })
})
