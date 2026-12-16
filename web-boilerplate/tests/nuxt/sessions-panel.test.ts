import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Me, Session, SessionList } from '#shared/types/api'
import SessionsPanel from '~/components/sessions/Panel.vue'
import SecurityDevices from '~/components/security/Devices.vue'
import { RpcError } from '~/utils/rpc-error'
import { StepUpCancelled } from '~/composables/useStepUp'

const call = vi.hoisted(() => vi.fn())
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
const toast = vi.hoisted(() => ({ add: vi.fn() }))
const navigate = vi.hoisted(() => vi.fn())

mockNuxtImport('createRpcTransport', () => () => ({ call }))
mockNuxtImport('useNotify', () => () => notify)
mockNuxtImport('useToast', () => () => toast)
mockNuxtImport('navigateTo', () => navigate)

const USER = '0b1c2d3e-0000-4000-8000-000000000001'

// ConfirmModal teleports into the page; a plain stand-in keeps the test about what the panel asks and does.
const ConfirmModal = defineComponent({
  props: { open: Boolean, title: String, confirmLabel: String, loading: Boolean, color: String, description: String },
  emits: ['update:open', 'confirm'],
  setup(props, { emit, slots }) {
    return () => props.open
      ? h('div', { 'role': 'dialog', 'aria-label': props.title }, [
          slots.default?.(),
          h('button', { 'data-testid': 'confirm', 'onClick': () => emit('confirm') }, props.confirmLabel),
          h('button', { 'data-testid': 'cancel', 'onClick': () => emit('update:open', false) }, 'Cancel')
        ])
      : null
  }
})

const minutes = (n: number) => n * 60_000

function session(id: string, patch: Partial<Session> = {}): Session {
  const now = Date.now()
  return {
    id, userId: 'u1', current: false, status: 'active', endReason: null, label: 'Firefox on Linux', browser: 'Firefox', os: 'Linux', deviceType: 'desktop',
    ip: '198.51.100.4', ipFirst: '198.51.100.4', location: { country: 'PH', countryName: 'Philippines', region: null, city: 'Cebu', label: 'Cebu, Philippines' },
    authMethod: 'google', mfaMethod: 'totp', app: null, createdAt: new Date(now - minutes(600)).toISOString(), lastSeenAt: new Date(now - 5000).toISOString(),
    lastActiveAt: new Date(now - 5000).toISOString(), expiresAt: new Date(now + minutes(6000)).toISOString(), endedAt: null, ...patch
  }
}

const mine = () => session('this-device-1', { current: true, label: 'Chrome on Windows', authMethod: 'password', mfaMethod: 'sms', ip: '203.0.113.7' })
const phone = () => session('phone-session-2', { label: 'Safari on iPhone', deviceType: 'mobile', lastSeenAt: new Date(Date.now() - minutes(3 * 60)).toISOString(), lastActiveAt: new Date(Date.now() - minutes(3 * 60)).toISOString(), status: 'offline' })
const gone = () => session('gone-session-3', { label: 'Edge on Windows', status: 'terminated', endedAt: new Date(Date.now() - minutes(30)).toISOString(), endReason: 'revoked_by_user' })
const body = (items: Session[], nextCursor: string | null = null): SessionList => ({ items, nextCursor, serverTime: new Date().toISOString() })

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(SessionsPanel, { props, global: { stubs: { ConfirmModal } } })
}

const buttons = (wrapper: VueWrapper) => wrapper.findAll('button')

describe('Sessions (your own)', () => {
  beforeEach(() => {
    call.mockReset()
    notify.success.mockReset()
    notify.error.mockReset()
    toast.add.mockReset()
    navigate.mockReset()
    useState<Me | null>('me').value = { id: USER, email: 'a@example.com', firstName: 'A', lastName: 'B', grants: [] } as unknown as Me
  })

  it('first load: shows this device first and clearly marked, then the others, with plain-words status and sign-in', async () => {
    call.mockResolvedValue(body([phone(), mine()]))
    const wrapper = await mount()
    await flushPromises()
    expect(call).toHaveBeenCalledWith('sessions.list', {})
    const items = [...wrapper.findAll('[data-testid="session-current"], [data-testid="session-item"]')]
    expect(items).toHaveLength(2)
    expect(items[0]!.attributes('data-testid')).toBe('session-current')
    expect(items[0]!.text()).toContain('Chrome on Windows')
    expect(items[0]!.text()).toContain('This device')
    expect(items[0]!.text()).toContain('Active now')
    expect(items[0]!.text()).toContain('IP address 203.0.113.7')
    expect(items[0]!.text()).toContain('Signed in with a password and a text message')
    expect(items[1]!.text()).toContain('Safari on iPhone')
    expect(items[1]!.text()).not.toContain('This device')
    expect(items[1]!.text()).toContain('Offline for 3 hours')
    expect(items[1]!.text()).toContain('Cebu, Philippines')
    expect(items[1]!.text()).toContain('Signed in with Google and an authenticator app')
    expect(items[1]!.find('time[title]').attributes('title')).toMatch(/\d{4}/)
    expect(wrapper.text()).not.toContain('Signed out')
    wrapper.unmount()
  })

  it('names the app of a single sign-on session and hides the server\'s browser and place, but keeps them for a public app', async () => {
    const server = session('app-server-1', { label: 'Node on Linux', ip: '198.51.100.99', app: { clientId: 'c1', name: 'Billing', serverSide: true, removed: false }, authMethod: 'sso', mfaMethod: null })
    const spa = session('app-public-2', { label: 'Chrome on Windows', app: { clientId: 'c2', name: 'Notes', serverSide: false, removed: false }, authMethod: 'sso', mfaMethod: null })
    const removed = session('app-gone-3', { label: 'Node on Linux', app: { clientId: 'c3', name: 'An app that was removed', serverSide: true, removed: true }, authMethod: 'sso', mfaMethod: null })
    call.mockResolvedValue(body([mine(), server, spa, removed]))
    const wrapper = await mount()
    await flushPromises()
    const items = [...wrapper.findAll('[data-testid="session-current"], [data-testid="session-item"]')]
    const [, billing, notes, gone] = items
    expect(billing!.text()).toContain('Signed in to Billing')
    expect(billing!.text()).not.toContain('Node on Linux')
    expect(billing!.text()).not.toContain('Cebu')
    expect(billing!.text()).not.toContain('198.51.100.99')
    expect(billing!.text()).not.toContain('single sign-on')
    expect(billing!.find('[data-testid="session-app-note"]').exists()).toBe(true)
    expect(notes!.text()).toContain('Signed in to Notes')
    expect(notes!.text()).toContain('Chrome on Windows')
    expect(notes!.text()).toContain('Cebu, Philippines')
    expect(gone!.text()).toContain('An app that was removed')
    expect(gone!.text()).not.toContain('Cebu')
    wrapper.unmount()
  })

  it('shows status with a word and an icon, never colour alone', async () => {
    call.mockResolvedValue(body([mine(), phone()]))
    const wrapper = await mount()
    await flushPromises()
    for (const status of wrapper.findAll('[data-testid="session-status"]')) {
      expect(status.text().length).toBeGreaterThan(3)
      expect(status.find('[class*="i-lucide-"], svg, span[class*="lucide"]').exists() || status.html().includes('lucide')).toBe(true)
    }
    wrapper.unmount()
  })

  it('shows an error with a retry, then the list', async () => {
    call.mockRejectedValueOnce(new RpcError(500, 'Something went wrong on the server.', { errorCode: 'internal_error' }))
    call.mockResolvedValue(body([mine()]))
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.text()).toContain('Retry')
    expect(wrapper.find('[data-testid="session-current"]').exists()).toBe(false)
    await buttons(wrapper).find(b => b.text() === 'Retry')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="session-current"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps the last list and says it could not refresh when a later refresh fails', async () => {
    call.mockResolvedValueOnce(body([mine(), phone()]))
    call.mockRejectedValueOnce(new RpcError(0, 'Network error.', { errorCode: 'network' }))
    const wrapper = await mount()
    await flushPromises()
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.text()).toContain('Could not refresh just now')
    expect(wrapper.findAll('[data-testid="session-item"]')).toHaveLength(1)
    call.mockResolvedValue(body([mine(), phone()]))
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(wrapper.text()).not.toContain('Could not refresh just now')
    wrapper.unmount()
  })

  it('shows signed-out sessions on request, with the reason in plain words', async () => {
    call.mockImplementation(async (_op: string, input: { include?: string }) => input.include ? body([mine(), gone()]) : body([mine()]))
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.text()).not.toContain('Edge on Windows')
    await wrapper.find('button[role="switch"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('sessions.list', { include: 'ended' })
    expect(wrapper.text()).toContain('Edge on Windows')
    expect(wrapper.text()).toContain('You signed it out')
    expect(wrapper.text()).not.toContain('revoked_by_user')
    wrapper.unmount()
  })

  it('ends one other session after a confirmation, then reloads the list', async () => {
    call.mockResolvedValue(body([mine(), phone()]))
    const wrapper = await mount()
    await flushPromises()
    await wrapper.find('[data-testid="session-item"] button').trigger('click')
    expect(wrapper.find('[role="dialog"]').text()).toContain('Safari on iPhone')
    expect(call).not.toHaveBeenCalledWith('sessions.revoke', expect.anything())
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('sessions.revoke', { id: 'phone-session-2' })
    expect(notify.success).toHaveBeenCalledWith('Signed out', 'Safari on iPhone was signed out.')
    expect(call.mock.calls.filter(c => c[0] === 'sessions.list').length).toBeGreaterThanOrEqual(2)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('says nothing and keeps the list when the verification is cancelled', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'sessions.revoke') throw new StepUpCancelled()
      return body([mine(), phone()])
    })
    const wrapper = await mount()
    await flushPromises()
    await wrapper.find('[data-testid="session-item"] button').trigger('click')
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(notify.error).not.toHaveBeenCalled()
    expect(notify.success).not.toHaveBeenCalled()
    expect(wrapper.findAll('[data-testid="session-item"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('treats a session that was already gone as done', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'sessions.revoke') throw new RpcError(404, 'Not found', { errorCode: 'not_found' })
      return body([mine(), phone()])
    })
    const wrapper = await mount()
    await flushPromises()
    await wrapper.find('[data-testid="session-item"] button').trigger('click')
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(notify.success).toHaveBeenCalledWith('Already signed out', 'That session had already ended.')
    expect(notify.error).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('signs out everywhere else after a confirmation, and says how many', async () => {
    call.mockImplementation(async (op: string) => op === 'sessions.revokeOthers' ? { revoked: 2 } : body([mine(), phone()]))
    const wrapper = await mount()
    await flushPromises()
    await buttons(wrapper).find(b => b.text() === 'Sign out everywhere else')!.trigger('click')
    expect(wrapper.find('[role="dialog"]').text()).toContain('You stay signed in on this device')
    expect(call).not.toHaveBeenCalledWith('sessions.revokeOthers', expect.anything())
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('sessions.revokeOthers', {})
    expect(notify.success).toHaveBeenCalledWith('Signed out everywhere else', '2 sessions signed out. You stay signed in here.')
    wrapper.unmount()
  })

  it('explains the case where the sign-in is not tracked (409) in plain words', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'sessions.revokeOthers') throw new RpcError(409, 'The access token has no session to keep', { errorCode: 'session_unknown' })
      return body([mine(), phone()])
    })
    const wrapper = await mount()
    await flushPromises()
    await buttons(wrapper).find(b => b.text() === 'Sign out everywhere else')!.trigger('click')
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(toast.add).toHaveBeenCalledTimes(1)
    const shown = toast.add.mock.calls[0]![0] as { description: string }
    expect(shown.description).toContain('Sign out and sign in again')
    expect(shown.description).not.toMatch(/session_unknown|token/i)
    expect(notify.error).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not offer "everywhere else" when there is nothing else, and says so', async () => {
    call.mockResolvedValue(body([mine()]))
    const wrapper = await mount()
    await flushPromises()
    expect(buttons(wrapper).find(b => b.text() === 'Sign out everywhere else')!.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('You are not signed in anywhere else.')
    wrapper.unmount()
  })

  it('signs out of this device through the normal sign-out', async () => {
    call.mockImplementation(async (op: string) => op === 'auth.logout' ? undefined : body([mine(), phone()]))
    const wrapper = await mount()
    await flushPromises()
    await wrapper.find('[data-testid="session-current"] button').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.logout', {})
    expect(call).not.toHaveBeenCalledWith('sessions.revoke', expect.anything())
    expect(navigate).toHaveBeenCalledWith('/login')
    wrapper.unmount()
  })
})

describe('Sessions (administrators)', () => {
  beforeEach(() => {
    call.mockReset()
    notify.success.mockReset()
    notify.error.mockReset()
    useState<Me | null>('me').value = { id: 'admin-id', email: 'admin@example.com', firstName: 'A', lastName: 'B', grants: [] } as unknown as Me
  })

  it('lists the sessions of that user, read-only without the permission to end them', async () => {
    call.mockResolvedValue(body([phone(), session('other-session-9')]))
    const wrapper = await mount({ userId: USER, canEnd: false })
    await flushPromises()
    expect(call).toHaveBeenCalledWith('users.sessions', { id: USER })
    expect(wrapper.findAll('[data-testid="session-item"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="session-current"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('This device')
    expect(buttons(wrapper).some(b => b.text() === 'End session')).toBe(false)
    expect(buttons(wrapper).some(b => b.text() === 'Sign out everywhere else')).toBe(false)
    wrapper.unmount()
  })

  it('ends a session of that user when allowed, after a confirmation', async () => {
    call.mockImplementation(async (op: string) => op === 'users.revokeSession' ? undefined : body([phone()]))
    const wrapper = await mount({ userId: USER, canEnd: true })
    await flushPromises()
    await buttons(wrapper).find(b => b.text() === 'End session')!.trigger('click')
    expect(wrapper.find('[role="dialog"]').text()).toContain('administrator')
    await wrapper.find('[data-testid="confirm"]').trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('users.revokeSession', { id: USER, sid: 'phone-session-2' })
    expect(notify.success).toHaveBeenCalledWith('Session ended', 'Safari on iPhone was signed out.')
    wrapper.unmount()
  })

  it('words the reason for the administrator, not for the person', async () => {
    call.mockImplementation(async (_op: string, input: { include?: string }) => input.include ? body([gone()]) : body([]))
    const wrapper = await mount({ userId: USER, canEnd: true })
    await flushPromises()
    await wrapper.find('button[role="switch"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('The person signed it out')
    expect(wrapper.text()).not.toContain('You signed it out')
    wrapper.unmount()
  })
})

describe('Devices: rename', () => {
  const device = (patch: Record<string, unknown> = {}) => ({
    id: '0b1c2d3e-0000-4000-8000-0000000000d1', label: 'Chrome on Windows', name: null, lastIp: '203.0.113.7', firstSeenAt: '2026-01-01T00:00:00.000Z',
    lastSeenAt: '2026-01-02T00:00:00.000Z', trusted: false, trustedUntil: null, blocked: false, blockedAt: null, browser: 'Chrome', os: 'Windows', deviceType: 'desktop', location: { label: 'Makati, Metro Manila, Philippines' }, current: true, ...patch
  })

  beforeEach(() => {
    clearNuxtData()
    call.mockReset()
    notify.success.mockReset()
    notify.error.mockReset()
  })

  it('renames a device inline and shows the detected name underneath', async () => {
    let named: string | null = null
    call.mockImplementation(async (op: string, input: { name?: string | null }) => {
      if (op === 'auth.deviceRename') {
        named = input.name ?? null
        return device({ name: named })
      }
      return [device({ name: named })]
    })
    const wrapper = await mountSuspended(SecurityDevices)
    await flushPromises()
    expect(wrapper.text()).toContain('Chrome on Windows')
    await wrapper.find('button[aria-label="Rename Chrome on Windows"]').trigger('click')
    const input = wrapper.find('input[maxlength="60"]')
    expect((input.element as HTMLInputElement).value).toBe('Chrome on Windows')
    await input.setValue('  Work laptop ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.deviceRename', { id: '0b1c2d3e-0000-4000-8000-0000000000d1', name: 'Work laptop' })
    expect(notify.success).toHaveBeenCalledWith('Device renamed')
    expect(wrapper.text()).toContain('Work laptop')
    expect(wrapper.text()).toContain('Detected as Chrome on Windows')
    wrapper.unmount()
  })

  it('goes back to the automatic name', async () => {
    let name: string | null = 'Work laptop'
    call.mockImplementation(async (op: string, input: { name?: string | null }) => {
      if (op === 'auth.deviceRename') {
        name = input.name ?? null
        return device({ name })
      }
      return [device({ name })]
    })
    const wrapper = await mountSuspended(SecurityDevices)
    await flushPromises()
    await wrapper.find('button[aria-label="Rename Work laptop"]').trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Use automatic name')!.trigger('click')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('auth.deviceRename', { id: '0b1c2d3e-0000-4000-8000-0000000000d1', name: null })
    expect(notify.success).toHaveBeenCalledWith('Using the automatic name')
    expect(wrapper.text()).not.toContain('Detected as')
    wrapper.unmount()
  })

  it('checks the name before sending it', async () => {
    call.mockResolvedValue([device()])
    const wrapper = await mountSuspended(SecurityDevices)
    await flushPromises()
    await wrapper.find('button[aria-label="Rename Chrome on Windows"]').trigger('click')
    await wrapper.find('input[maxlength="60"]').setValue('   ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Enter a name.')
    expect(call).not.toHaveBeenCalledWith('auth.deviceRename', expect.anything())
    wrapper.unmount()
  })

  it('cancels without sending anything', async () => {
    call.mockResolvedValue([device()])
    const wrapper = await mountSuspended(SecurityDevices)
    await flushPromises()
    await wrapper.find('button[aria-label="Rename Chrome on Windows"]').trigger('click')
    await wrapper.findAll('button').find(b => b.text() === 'Cancel')!.trigger('click')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(call).not.toHaveBeenCalledWith('auth.deviceRename', expect.anything())
    wrapper.unmount()
  })
})
