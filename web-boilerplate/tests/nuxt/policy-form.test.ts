import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#imports'
import type { AttributeCatalog, Me, Permission, Policy } from '#shared/types/api'
import ConditionBuilder from '~/components/ConditionBuilder.vue'
import GrantsEditor from '~/components/GrantsEditor.vue'
import PolicyForm from '~/components/PolicyForm.vue'
import RuleValueInput from '~/components/RuleValueInput.vue'
import { newRow } from '~/utils/grants'
import { prettyJson } from '~/utils/format'
import { CATALOG, PERMISSIONS, WITH_INVOICES } from '../unit/helpers/rule-catalog'

const call = vi.hoisted(() => vi.fn())
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))

mockNuxtImport('createRpcTransport', () => () => ({ call }))
mockNuxtImport('useNotify', () => () => notify)

let catalog: AttributeCatalog
let permissions: Permission[]

function signIn(...codes: string[]) {
  useState<Me | null>('me').value = { id: 'u1', email: 'a@example.com', firstName: 'A', lastName: 'B', grants: codes.map(permission => ({ permission })) } as unknown as Me
}

beforeEach(() => {
  clearNuxtData()
  catalog = CATALOG
  permissions = PERMISSIONS
  call.mockReset()
  notify.success.mockReset()
  notify.error.mockReset()
  signIn('*')
  call.mockImplementation(async (op: string, input: Record<string, unknown>) => {
    if (op === 'policies.attributes') return catalog
    if (op === 'permissions.list') return permissions
    if (op === 'roles.list') return [{ name: 'admin' }, { name: 'manager' }]
    if (op === 'policies.create' || op === 'policies.update') return { id: 'p1', name: 'x', ...input }
    return null
  })
})

const policy = (patch: Partial<Policy>): Policy => ({
  id: 'p1', name: 'no-deletes', description: null, effect: 'deny', actions: ['users:delete'], condition: null, fields: null, enabled: true, isSystem: false, createdAt: '', updatedAt: '', ...patch
} as Policy)

async function mountForm(props: { policy?: Policy, readonly?: boolean } = {}) {
  const wrapper = await mountSuspended(PolicyForm, { props })
  await flushPromises()
  return wrapper
}

const button = (wrapper: Awaited<ReturnType<typeof mountForm>>, text: string) => wrapper.findAll('button').find(item => item.text().includes(text))!
const summary = (wrapper: Awaited<ReturnType<typeof mountForm>>) => wrapper.find('[data-testid="policy-summary"]')

describe('PolicyForm', () => {
  it('says what is missing and sends nothing', async () => {
    const wrapper = await mountForm()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Give the rule a name of at least 2 letters.')
    expect(wrapper.text()).toContain('Choose at least one action.')
    expect(call).not.toHaveBeenCalledWith('policies.create', expect.anything())
    wrapper.unmount()
  })

  it('creates a rule from a starting point, without any text to write', async () => {
    const wrapper = await mountForm()
    expect(wrapper.find('[data-testid="start-office-hours"]').exists()).toBe(false)
    wrapper.findComponent({ name: 'ActionPicker' }).vm.$emit('update:modelValue', ['users:delete'])
    await flushPromises()
    await wrapper.find('[data-testid="start-office-hours"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="condition-row"]')).toHaveLength(2)
    expect(summary(wrapper).text()).toContain('Blocks “Delete users” for everyone, including super admins, unless it is Monday to Friday and the time is between 09:00 and 18:00 (Asia/Manila time).')

    await wrapper.findAll('button').find(item => item.attributes('aria-label') === 'Friday')!.trigger('click')
    await flushPromises()
    expect(summary(wrapper).text()).toContain('Monday to Thursday')

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('policies.create', {
      name: 'only-during-office-hours',
      description: null,
      effect: 'deny',
      actions: ['users:delete'],
      condition: { not: { all: [
        { attr: 'env.localDay', op: 'in', value: [1, 2, 3, 4] },
        { all: [{ attr: 'env.localHour', op: 'gte', value: 9 }, { attr: 'env.localHour', op: 'lt', value: 18 }] }
      ] } },
      fields: null,
      enabled: true
    })
    wrapper.unmount()
  })

  it('does not save while a condition is unfinished', async () => {
    const wrapper = await mountForm({ policy: policy({}) })
    await button(wrapper, 'Add a condition').trigger('click')
    await flushPromises()
    expect(summary(wrapper).text()).toContain('Finish the condition above')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toContain('Choose what to check.')
    expect(call).not.toHaveBeenCalledWith('policies.update', expect.anything())

    await button(wrapper, 'Discard').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="condition-row"]')).toHaveLength(0)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('policies.update', expect.objectContaining({ id: 'p1', condition: null }))
    wrapper.unmount()
  })

  it('adds a condition step by step, and writes only finished ones', async () => {
    const first = { attr: 'subject.mfa', op: 'eq', value: false }
    const wrapper = await mountForm({ policy: policy({ condition: first }) })
    const builder = wrapper.findComponent(ConditionBuilder)
    const select = (label: string) => wrapper.findAllComponents({ name: 'USelectMenu' }).concat(wrapper.findAllComponents({ name: 'USelect' })).find(item => String(item.vm.$attrs['aria-label']).startsWith(label))!
    await button(wrapper, 'Add a condition').trigger('click')
    await flushPromises()
    expect(JSON.parse(builder.props('modelValue') as string)).toEqual(first)
    select('Condition 2, what to check').vm.$emit('update:modelValue', 'resource.department')
    await flushPromises()
    expect(JSON.parse(builder.props('modelValue') as string)).toEqual(first)
    expect(summary(wrapper).text()).toContain('Finish the condition above')
    select('Condition 2, comparison').vm.$emit('update:modelValue', 'eq:ref')
    await flushPromises()
    expect(summary(wrapper).text()).toContain('when the person has not used two-step verification and the record’s department is the same as the person’s own department')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('policies.update', expect.objectContaining({
      condition: { all: [first, { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } }] }
    }))
    wrapper.unmount()
  })

  it('keeps a condition it cannot show exactly as it is', async () => {
    const condition = { any: [{ all: [{ any: [{ attr: 'subject.mfa', op: 'eq', value: true }, { attr: 'env.hour', op: 'lt', value: 2 }] }, { attr: 'subject.level', op: 'gt', value: 5 }] }, { attr: 'subject.level', op: 'eq', value: 1 }] }
    const wrapper = await mountForm({ policy: policy({ condition }) })
    expect(wrapper.find('[data-testid="condition-too-detailed"]').exists()).toBe(true)
    expect(button(wrapper, 'Use the simple form').attributes('disabled')).toBeDefined()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(prettyJson(condition))
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(call).toHaveBeenCalledWith('policies.update', expect.objectContaining({ condition }))
    wrapper.unmount()
  })

  it('goes to the text and back', async () => {
    const condition = { attr: 'resource.department', op: 'eq', value: 'sales' }
    const wrapper = await mountForm({ policy: policy({ condition }) })
    expect(wrapper.find('textarea').exists()).toBe(false)
    await button(wrapper, 'Advanced: show as text').trigger('click')
    await flushPromises()
    await wrapper.find('textarea').setValue('{"attr":"resource.status","op":"eq","value":"pending"}')
    await button(wrapper, 'Use the simple form').trigger('click')
    await flushPromises()
    expect(summary(wrapper).text()).toContain('when the record’s account status is “pending”')
    wrapper.unmount()
  })

  it('warns before a rule opens an action to everyone, and offers fields where they exist', async () => {
    const wrapper = await mountForm({ policy: policy({ effect: 'allow', actions: ['users:update'], fields: ['firstName'] }) })
    expect(wrapper.text()).toContain('This opens the actions to everyone')
    expect(wrapper.text()).toContain('Only these fields')
    expect(summary(wrapper).text()).toContain('(only the first name)')
    wrapper.unmount()
  })

  it('works for a permission and details the web app has never heard of', async () => {
    catalog = WITH_INVOICES.catalog
    permissions = WITH_INVOICES.permissions
    const condition = { attr: 'resource.paymentState', op: 'eq', value: 'unpaid' }
    const wrapper = await mountForm({ policy: policy({ actions: ['sales-invoices:update'], condition }) })
    const items = (wrapper.findComponent({ name: 'ActionPicker' }).props('items') as { label: string }[][]).flat().map(item => item.label)
    expect(items).toEqual(expect.arrayContaining(['Sales invoices', 'Change an invoice']))
    expect(summary(wrapper).text()).toContain('Blocks “Change an invoice” for everyone, including super admins, when the record’s payment state is “unpaid”.')
    const value = wrapper.findComponent(RuleValueInput)
    expect(value.props('attribute')).toMatchObject({ label: 'Payment state', enum: ['unpaid', 'paid'] })
    value.vm.$emit('update:modelValue', 'paid')
    await flushPromises()
    expect(summary(wrapper).text()).toContain('is “paid”')
    wrapper.unmount()
  })

  it('shows a built-in rule without anything to change', async () => {
    const wrapper = await mountForm({ policy: policy({ isSystem: true, actions: ['roles:update'], condition: { attr: 'resource.isSystem', op: 'eq', value: true } }), readonly: true })
    expect(summary(wrapper).text()).toContain('when the record is built in')
    expect(button(wrapper, 'Add a condition')).toBeUndefined()
    expect(button(wrapper, 'Save policy')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('ConditionBuilder', () => {
  it('falls back to the text when this account may not read the catalog', async () => {
    signIn('users:read')
    const wrapper = await mountSuspended(ConditionBuilder, { props: { modelValue: '', actions: ['users:read'], lead: 'Block', always: 'Always.' } })
    await flushPromises()
    expect(wrapper.find('textarea').exists()).toBe(true)
    expect(call).not.toHaveBeenCalledWith('policies.attributes', expect.anything())
    wrapper.unmount()
  })

  it('does not touch the text of a rule that is only opened', async () => {
    const text = '{"op":"eq","attr":"subject.mfa","value":true}'
    const wrapper = await mountSuspended(ConditionBuilder, { props: { modelValue: text, actions: [], lead: 'Block', always: 'Always.' } })
    await flushPromises()
    expect(wrapper.findAll('[data-testid="condition-row"]')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('GrantsEditor', () => {
  it('offers the system tools only to people who hold them', async () => {
    const codes = async () => {
      const wrapper = await mountSuspended(GrantsEditor, { props: { modelValue: [newRow()], permissions } })
      await flushPromises()
      const items = (wrapper.findComponent({ name: 'USelectMenu' }).props('items') as { value?: string }[][]).flat().map(item => item.value)
      wrapper.unmount()
      return items
    }
    expect(await codes()).not.toContain('system:restart')
    signIn('*', 'system:*')
    expect(await codes()).toContain('system:restart')
  })

  it('shows a limit in the simple form', async () => {
    const row = newRow({ permission: 'users:read', conditionText: prettyJson({ attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } }) })
    const wrapper = await mountSuspended(GrantsEditor, { props: { modelValue: [row], permissions } })
    await flushPromises()
    expect(wrapper.text()).toContain('This permission counts')
    expect(wrapper.findAll('[data-testid="condition-row"]')).toHaveLength(1)
    expect(wrapper.find('textarea').exists()).toBe(false)
    wrapper.unmount()
  })
})
