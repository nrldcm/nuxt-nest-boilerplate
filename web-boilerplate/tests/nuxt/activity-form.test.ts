import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { Me } from '#shared/types/api'
import type { ActivityPreview } from '#shared/types/schedule'
import ActivityForm from '~/components/system/ActivityForm.vue'
import WhatsNewLink from '~/components/WhatsNewLink.vue'
import WhatsNewPage from '~/pages/whats-new.vue'
import { zonedToIso } from '~/utils/system-activities'

const call = vi.hoisted(() => vi.fn())
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))

mockNuxtImport('createRpcTransport', () => () => ({ call }))
mockNuxtImport('useNotify', () => () => notify)

const PREVIEW: ActivityPreview = {
  banner: { title: 'Planned update', message: 'The app may be unavailable for about 15 minutes. Please save your work before then.' },
  notices: [
    { kind: 'scheduled', when: null, channels: { inApp: { title: 'Planned update on Tue, Dec 15, 10:00 PM (Manila time)', body: 'Please save your work before then.', severity: 'warning' }, email: null, sms: null } }
  ]
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const inTenDays = () => {
  const date = new Date(Date.now() + 10 * 86_400_000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T10:00`
}

beforeEach(() => {
  call.mockReset()
  notify.success.mockReset()
  notify.error.mockReset()
  localStorage.clear()
  useState<Me | null>('me').value = { id: 'u1', email: 'a@example.com', firstName: 'A', lastName: 'B', grants: [{ permission: 'system:schedule' }] } as unknown as Me
  call.mockImplementation(async (op: string) => {
    if (op === 'system.activityPreview') return PREVIEW
    if (op === 'system.activityCreate') return { id: 'a1', title: 'Release 1.2' }
    return null
  })
})

describe('Planned activity form', () => {
  it('says what is missing in plain words and sends nothing', async () => {
    const wrapper = await mountSuspended(ActivityForm)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="activity-problem"]').text()).toContain('Some details need a look')
    expect(wrapper.text()).toContain('Give it a name of at least 3 characters.')
    expect(wrapper.text()).toContain('Choose when it starts.')
    expect(call).not.toHaveBeenCalledWith('system.activityCreate', expect.anything())
    expect(wrapper.find('[data-testid="preview-waiting"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows the preview from the API once the form is complete, in the chosen time zone, and saves the same request', async () => {
    const wrapper = await mountSuspended(ActivityForm)
    await wrapper.find('input[placeholder="Release 1.2"]').setValue('Release 1.2')
    const start = inTenDays()
    await wrapper.find('input[type="datetime-local"]').setValue(start)
    await wait(800)
    await flushPromises()

    const previewCall = call.mock.calls.find(([op]) => op === 'system.activityPreview')
    expect(previewCall).toBeDefined()
    const body = previewCall![1] as { startsAt: string, timezone: string, title: string }
    expect(body.title).toBe('Release 1.2')
    expect(body.startsAt).toBe(zonedToIso(start, body.timezone))
    expect(wrapper.find('[data-testid="preview-banner"]').text()).toContain('Planned update. The app may be unavailable for about 15 minutes.')
    expect(wrapper.findAll('[data-testid="preview-notice"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('Planned update on Tue, Dec 15, 10:00 PM (Manila time)')

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('system.activityCreate', body)
    expect(notify.success).toHaveBeenCalled()
    expect(wrapper.emitted('saved')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows a plain problem from the API in the preview', async () => {
    call.mockImplementation(async (op: string) => {
      if (op === 'system.activityPreview') throw new (await import('~/utils/rpc-error')).RpcError(400, 'x', { errorCode: 'unknown_features' })
      return null
    })
    const wrapper = await mountSuspended(ActivityForm)
    await wrapper.find('input[placeholder="Release 1.2"]').setValue('Release 1.2')
    await wrapper.find('input[type="datetime-local"]').setValue(inTenDays())
    await wait(800)
    await flushPromises()
    expect(wrapper.find('[data-testid="preview-problem"]').text()).toContain('not known any more')
    wrapper.unmount()
  })
})

describe('Version label and What is new', () => {
  it('shows the version with a "New" dot until the page was opened', async () => {
    const wrapper = await mountSuspended(WhatsNewLink)
    await flushPromises()
    expect(wrapper.find('[data-testid="whats-new-version"]').text()).toMatch(/^v\d+\.\d+\.\d+/)
    expect(wrapper.attributes('href')).toBe('/whats-new')
    expect(wrapper.find('[data-testid="whats-new-dot"]').exists()).toBe(true)

    const page = await mountSuspended(WhatsNewPage)
    await flushPromises()
    expect(localStorage.getItem('whats-new-seen')).toContain(wrapper.find('[data-testid="whats-new-version"]').text().slice(1))
    await flushPromises()
    expect(wrapper.find('[data-testid="whats-new-dot"]').exists()).toBe(false)
    wrapper.unmount()
    page.unmount()
  })

  it('shows the dot again when the version is not the one that was seen', async () => {
    localStorage.setItem('whats-new-seen', JSON.stringify('0.9.0'))
    const wrapper = await mountSuspended(WhatsNewLink)
    await flushPromises()
    expect(wrapper.find('[data-testid="whats-new-dot"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('has no dot once the current version was seen', async () => {
    const version = useRuntimeConfig().public.appVersion as string
    localStorage.setItem('whats-new-seen', version)
    const wrapper = await mountSuspended(WhatsNewLink)
    await flushPromises()
    expect(wrapper.find('[data-testid="whats-new-dot"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
