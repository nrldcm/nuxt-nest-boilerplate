import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { NotificationCounts, SystemStatus } from '#shared/types/api'
import MaintenancePage from '~/components/MaintenancePage.vue'
import NotificationBell from '~/components/NotificationBell.vue'
import StatusBanner from '~/components/StatusBanner.vue'

const call = vi.hoisted(() => vi.fn())

mockNuxtImport('useRpc', () => () => ({ call }))

const planned = { kind: 'update', timezone: 'Asia/Manila', status: 'scheduled' } as const

function status(partial: Partial<SystemStatus>) {
  useState<SystemStatus | null>('system-status').value = { maintenance: { active: false, message: null, endsAt: null }, features: {}, upcoming: [], ...partial }
}

beforeEach(() => {
  call.mockReset()
  localStorage.clear()
})

describe('MaintenancePage', () => {
  it('shows the message and the expected time in plain words', async () => {
    status({ maintenance: { active: true, message: 'We are upgrading the system.', endsAt: new Date(Date.now() + 90 * 60_000).toISOString() } })
    const wrapper = await mountSuspended(MaintenancePage)
    expect(wrapper.text()).toContain('We are upgrading the system.')
    expect(wrapper.text()).toMatch(/Expected back in about 1 h/)
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  it('falls back to a friendly line when there is no message or end time', async () => {
    status({ maintenance: { active: true, message: null, endsAt: null } })
    const wrapper = await mountSuspended(MaintenancePage)
    expect(wrapper.text()).toContain('check back soon')
    expect(wrapper.text()).not.toContain('Expected back')
  })
})

describe('StatusBanner', () => {
  const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

  it('shows a short countdown inside the last hour, and a dismissal does not hide it', async () => {
    status({ upcoming: [{ ...planned, id: 'u1', title: 'Planned update', message: 'Save your work.', startsAt: soon(12), endsAt: null, impact: 'slow' }] })
    const wrapper = await mountSuspended(StatusBanner)
    expect(wrapper.text()).toMatch(/Planned update in 1[12] min\. Save your work\./)
    await wrapper.find('button[aria-label="Dismiss notice"]').trigger('click')
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
  })

  it('can be dismissed while the activity is still hours away', async () => {
    status({ upcoming: [{ ...planned, id: 'u2', title: 'Planned update', message: 'The app may be slow for a while.', startsAt: soon(300), endsAt: null, impact: 'slow' }] })
    const wrapper = await mountSuspended(StatusBanner)
    expect(wrapper.text()).toContain('The app may be slow for a while.')
    await wrapper.find('button[aria-label="Dismiss notice"]').trigger('click')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('renders nothing when nothing is planned', async () => {
    status({ upcoming: [] })
    const wrapper = await mountSuspended(StatusBanner)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })
})

describe('NotificationBell', () => {
  function counts(unread: number, critical = 0): NotificationCounts {
    return {
      inbox: { total: unread, unread, bySeverity: { critical, warning: unread - critical, info: 0 }, byCategory: { security: unread, account: 0, system: 0, app: 0 } },
      archived: { total: 0 },
      all: { total: unread, unread }
    }
  }

  async function mountWith(value: NotificationCounts) {
    const wrapper = await mountSuspended(NotificationBell)
    const store = useNotifications()
    store.receiveCounts(value)
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('shows the exact unread count and labels it for screen readers', async () => {
    const wrapper = await mountWith(counts(7))
    expect(wrapper.text()).toContain('7')
    expect(wrapper.find('button[aria-label="Notifications, 7 unread"]').exists()).toBe(true)
  })

  it('caps the badge at 99+ and mentions critical alerts', async () => {
    const wrapper = await mountWith(counts(150, 2))
    expect(wrapper.text()).toContain('99+')
    expect(wrapper.find('button[aria-label$="including critical"]').exists()).toBe(true)
  })

  it('hides the badge at zero', async () => {
    const wrapper = await mountWith(counts(0))
    expect(wrapper.find('button[aria-label="Notifications"]').exists()).toBe(true)
  })
})
