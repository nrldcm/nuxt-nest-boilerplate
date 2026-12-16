import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConditionEditor from '~/components/ConditionEditor.vue'
import GrantsEditor from '~/components/GrantsEditor.vue'
import PaginationBar from '~/components/PaginationBar.vue'
import StatusBadge from '~/components/StatusBadge.vue'
import { newRow } from '~/utils/grants'

describe('ConditionEditor', () => {
  it('flags invalid JSON', async () => {
    const wrapper = await mountSuspended(ConditionEditor, { props: { modelValue: '{ nope' } })
    expect(wrapper.text()).toContain('Invalid JSON')
  })

  it('accepts valid JSON and an empty condition', async () => {
    const valid = await mountSuspended(ConditionEditor, { props: { modelValue: '{"attr":"env.hour","op":"gte","value":8}' } })
    expect(valid.text()).toContain('Valid JSON')
    const empty = await mountSuspended(ConditionEditor, { props: { modelValue: '' } })
    expect(empty.text()).toContain('No condition')
  })

  it('shows a server-side validation error', async () => {
    const wrapper = await mountSuspended(ConditionEditor, { props: { modelValue: '{"attr":"x"}', error: 'unknown attribute "x"' } })
    expect(wrapper.text()).toContain('unknown attribute "x"')
  })
})

describe('GrantsEditor', () => {
  it('adds and removes grant rows', async () => {
    const wrapper = await mountSuspended(GrantsEditor, {
      props: { modelValue: [newRow({ permission: 'users:read' })], permissions: [{ code: 'users:read', description: 'View users' }, { code: 'users:create', description: 'Create users' }] }
    })
    const add = wrapper.findAll('button').find(button => button.text().includes('Add grant'))!
    await add.trigger('click')
    const added = wrapper.emitted('update:modelValue')!.at(-1)![0] as unknown[]
    expect(added).toHaveLength(2)

    const remove = wrapper.find('button[aria-label="Remove grant"]')
    await remove.trigger('click')
    const removed = wrapper.emitted('update:modelValue')!.at(-1)![0] as unknown[]
    expect(removed).toHaveLength(1)
  })

  it('shows row errors', async () => {
    const wrapper = await mountSuspended(GrantsEditor, {
      props: { modelValue: [newRow({ permission: 'users:read' })], permissions: [{ code: 'users:read', description: 'View users' }], errors: { 0: 'A permission may appear only once' } }
    })
    expect(wrapper.text()).toContain('A permission may appear only once')
  })

  it('explains an empty role', async () => {
    const wrapper = await mountSuspended(GrantsEditor, { props: { modelValue: [], permissions: [] } })
    expect(wrapper.text()).toContain('No grants')
  })
})

describe('PaginationBar', () => {
  it('summarises the visible range', async () => {
    const wrapper = await mountSuspended(PaginationBar, { props: { page: 2, limit: 20, total: 95 } })
    expect(wrapper.text()).toContain('21-40 of 95')
    const last = await mountSuspended(PaginationBar, { props: { page: 5, limit: 20, total: 95 } })
    expect(last.text()).toContain('81-95 of 95')
    const none = await mountSuspended(PaginationBar, { props: { page: 1, limit: 20, total: 0 } })
    expect(none.text()).toContain('0 results')
  })
})

describe('StatusBadge', () => {
  it('renders its value', async () => {
    const wrapper = await mountSuspended(StatusBadge, { props: { value: 'suspended', kind: 'user' } })
    expect(wrapper.text()).toBe('suspended')
  })

  it('colours http statuses by class', async () => {
    const ok = await mountSuspended(StatusBadge, { props: { value: 200, kind: 'http' } })
    const bad = await mountSuspended(StatusBadge, { props: { value: 503, kind: 'http' } })
    expect(ok.html()).not.toBe(bad.html())
  })
})
