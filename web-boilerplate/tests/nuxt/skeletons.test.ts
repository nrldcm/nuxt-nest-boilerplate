import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import DataRegion from '~/components/DataRegion.vue'
import SkeletonTable from '~/components/SkeletonTable.vue'
import SkeletonForm from '~/components/SkeletonForm.vue'
import SkeletonList from '~/components/SkeletonList.vue'
import SkeletonStats from '~/components/SkeletonStats.vue'

function quiet(html: string) {
  // Nuxt UI's own skeleton announces itself; ours must not, there is one message per region.
  expect(html).not.toContain('role="alert"')
  expect(html).not.toContain('aria-live')
  expect(html).not.toContain('aria-busy')
}

describe('shared skeletons', () => {
  it('SkeletonTable follows the page columns, shows the real titles and is hidden from screen readers', async () => {
    const wrapper = await mountSuspended(SkeletonTable, {
      props: { rows: 4, pager: true, columns: [{ label: 'Name', kind: 'person' }, { label: 'Status', kind: 'badge' }, { kind: 'actions' }] }
    })
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['Name', 'Status', ''])
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)
    expect(wrapper.findAll('tbody tr')[0]!.findAll('td')).toHaveLength(3)
    expect(wrapper.find('.rounded-full').exists()).toBe(true)
    quiet(wrapper.html())
  })

  it('SkeletonList draws the asked rows, lines and trailing buttons', async () => {
    const wrapper = await mountSuspended(SkeletonList, { props: { rows: 3, lines: 3, leading: 'avatar', trailing: 'buttons' } })
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.findAll(':scope > div')).toHaveLength(3)
    quiet(wrapper.html())
  })

  it('SkeletonForm draws one card per section with that many fields, and an optional menu', async () => {
    const wrapper = await mountSuspended(SkeletonForm, { props: { sections: [3, 1], summary: true, nav: true } })
    expect(wrapper.attributes('aria-hidden')).toBe('true')
    const cards = wrapper.findAll('.ring-default')
    expect(cards).toHaveLength(3)
    expect(cards[1]!.findAll('.grid > div')).toHaveLength(3)
    expect(cards[2]!.findAll('.grid > div')).toHaveLength(1)
    quiet(wrapper.html())
  })

  it('SkeletonStats has a card for a number, a summary, a chart of a given height and a list', async () => {
    for (const kind of ['stat', 'summary', 'chart', 'list'] as const) {
      const wrapper = await mountSuspended(SkeletonStats, { props: { kind, chartClass: 'h-55', rows: 2 } })
      expect(wrapper.attributes('aria-hidden')).toBe('true')
      quiet(wrapper.html())
    }
    const chart = await mountSuspended(SkeletonStats, { props: { kind: 'chart', chartClass: 'h-55' } })
    expect(chart.find('.h-55').exists()).toBe(true)
  })
})

describe('DataRegion', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const slots = { default: '<p id="content">rows</p>', skeleton: '<p id="skeleton">placeholder</p>' }

  it('shows nothing for a moment, then the skeleton, then the content; one polite message', async () => {
    const wrapper = await mountSuspended(DataRegion, { props: { label: 'users', loading: true }, slots })
    expect(wrapper.find('#skeleton').exists()).toBe(false)
    expect(wrapper.find('#content').exists()).toBe(false)
    expect(wrapper.attributes('aria-busy')).toBe('true')
    vi.advanceTimersByTime(160)
    await nextTick()
    expect(wrapper.find('#skeleton').exists()).toBe(true)
    expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
    expect(wrapper.find('[role="status"]').text()).toBe('Loading users')

    await wrapper.setProps({ loading: false })
    // Held a little so it can be read, not flashed.
    expect(wrapper.find('#skeleton').exists()).toBe(true)
    vi.advanceTimersByTime(450)
    await nextTick()
    expect(wrapper.find('#skeleton').exists()).toBe(false)
    expect(wrapper.find('#content').exists()).toBe(true)
    expect(wrapper.attributes('aria-busy')).toBe('false')
    expect(wrapper.find('[role="status"]').text()).toBe('Finished loading users')
  })

  it('a fast answer never shows the skeleton or announces anything', async () => {
    const wrapper = await mountSuspended(DataRegion, { props: { label: 'users', loading: true }, slots })
    vi.advanceTimersByTime(80)
    await wrapper.setProps({ loading: false })
    expect(wrapper.find('#skeleton').exists()).toBe(false)
    expect(wrapper.find('#content').exists()).toBe(true)
    expect(wrapper.find('[role="status"]').text()).toBe('')
  })

  it('a refetch keeps the content, dims it and shows a thin bar after the delay', async () => {
    const wrapper = await mountSuspended(DataRegion, { props: { label: 'users', refreshing: true }, slots })
    expect(wrapper.find('#content').exists()).toBe(true)
    expect(wrapper.find('#skeleton').exists()).toBe(false)
    expect(wrapper.find('.refresh-bar').exists()).toBe(false)
    vi.advanceTimersByTime(160)
    await nextTick()
    expect(wrapper.find('.refresh-bar').exists()).toBe(true)
    expect(wrapper.find('#content').element.parentElement!.className).toContain('opacity-60')
    expect(wrapper.find('#skeleton').exists()).toBe(false)
  })

  it('empty and error are different states from loading, and the error keeps a Retry button', async () => {
    const empty = await mountSuspended(DataRegion, { props: { label: 'users', empty: true, emptyTitle: 'No users match' }, slots })
    expect(empty.text()).toContain('No users match')
    expect(empty.find('#content').exists()).toBe(false)
    expect(empty.find('[role="alert"]').exists()).toBe(false)

    const failed = await mountSuspended(DataRegion, { props: { label: 'users', error: { statusCode: 500, message: 'x' } }, slots })
    expect(failed.find('[role="alert"]').exists()).toBe(true)
    const retry = failed.findAll('button').find(b => b.text() === 'Retry')!
    expect(retry).toBeTruthy()
    await retry.trigger('click')
    expect(failed.emitted('retry')).toHaveLength(1)
  })

  it('a second region can stay silent', async () => {
    const wrapper = await mountSuspended(DataRegion, { props: { label: 'summary', loading: true, announce: false }, slots })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })
})
