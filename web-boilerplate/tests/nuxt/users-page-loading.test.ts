import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import DataRegion from '~/components/DataRegion.vue'
import SkeletonTable from '~/components/SkeletonTable.vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import UsersPage from '~/pages/users/index.vue'

const call = vi.hoisted(() => vi.fn())

// useRpcData calls useRpc from its own module, so the browser transport is what gets replaced.
mockNuxtImport('createRpcTransport', () => () => ({ call }))

function user(n: number) {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    email: `person${n}@example.com`,
    firstName: `Person${n}`,
    lastName: 'Tester',
    department: null,
    status: 'active',
    locked: false,
    roles: [],
    lastLoginAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function tick(ms: number) {
  await new Promise(resolve => setTimeout(resolve, ms))
  await flushPromises()
}

describe('users page loading states', () => {
  beforeEach(() => {
    clearNuxtData()
    call.mockReset()
  })

  it('first load: a section that has no data yet shows nothing, then a skeleton, then its content', async () => {
    const first = deferred<unknown>()
    call.mockReturnValueOnce(first.promise)
    const Section = defineComponent({
      setup() {
        const { data, loading, refreshing, error, refresh } = useRpcData('users.list', {}, { key: 'users-first-load' })
        return () => h('div', [
          h('input', { placeholder: 'Search name or email' }),
          h(DataRegion, { label: 'users', loading: loading.value, refreshing: refreshing.value, error: error.value, onRetry: refresh }, {
            skeleton: () => h(SkeletonTable, { columns: [{ label: 'Name' }] }),
            default: () => h('p', data.value?.items.map(item => item.email).join(','))
          })
        ])
      }
    })
    const wrapper = mount(Section)

    expect(wrapper.find('input').exists()).toBe(true)
    expect(wrapper.find('table').exists()).toBe(false)
    await tick(200)
    expect(wrapper.find('[aria-hidden="true"] table').exists()).toBe(true)
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.find('input').exists()).toBe(true)

    first.resolve({ items: [user(1), user(2)], total: 2, page: 1, limit: 20 })
    await tick(500)
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.text()).toContain('person1@example.com')
    expect(wrapper.text()).toContain('person2@example.com')
  })

  it('refetch: the old rows stay on screen, dimmed, with a thin bar, and no skeleton comes back', async () => {
    call.mockResolvedValue({ items: [user(1)], total: 1, page: 1, limit: 20 })
    const wrapper = await mountSuspended(UsersPage)
    await tick(500)
    expect(wrapper.text()).toContain('person1@example.com')

    const second = deferred<unknown>()
    call.mockReturnValueOnce(second.promise)
    await wrapper.find('button[aria-label="Refresh"]').trigger('click')
    await tick(200)
    expect(wrapper.text()).toContain('person1@example.com')
    expect(wrapper.find('[aria-hidden="true"] table').exists()).toBe(false)
    expect(wrapper.find('.refresh-bar').exists()).toBe(true)
    expect(wrapper.find('.opacity-60').exists()).toBe(true)

    second.resolve({ items: [user(1), user(3)], total: 2, page: 1, limit: 20 })
    await tick(500)
    expect(wrapper.text()).toContain('person3@example.com')
    expect(wrapper.find('.refresh-bar').exists()).toBe(false)
  })

  it('empty: says so in plain words, with no skeleton and no error', async () => {
    call.mockResolvedValueOnce({ items: [], total: 0, page: 1, limit: 20 })
    const wrapper = await mountSuspended(UsersPage)
    await tick(500)
    expect(wrapper.text()).toContain('No users match these filters')
    expect(wrapper.find('[aria-hidden="true"] table').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('error: shows the problem with Retry, and Retry loads again', async () => {
    const { RpcError } = await import('~/utils/rpc-error')
    call.mockRejectedValueOnce(new RpcError(500, 'Server problem'))
    const wrapper = await mountSuspended(UsersPage)
    await tick(500)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('[aria-hidden="true"] table').exists()).toBe(false)

    call.mockResolvedValueOnce({ items: [user(4)], total: 1, page: 1, limit: 20 })
    await wrapper.findAll('button').find(b => b.text() === 'Retry')!.trigger('click')
    await tick(800)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('person4@example.com')
  })
})
