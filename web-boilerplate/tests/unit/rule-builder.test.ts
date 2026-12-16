import { describe, expect, it } from 'vitest'
import {
  actionGroups, actionLabel, addressRange, attributeAt, attributesFor, buildCondition, choicesFor, coversPolicies, daysText, describeCondition, describePolicy, detailTitle,
  humanise, limitableFields, newRuleRow, parseCondition, policyName, rowProblem, ruleProblem, startingPoints, valueKind, withAttribute, withChoice
} from '../../app/utils/rule-builder'
import type { RuleContext, RuleModel } from '../../app/utils/rule-builder'
import { CATALOG, PERMISSIONS, SEED_RULES, WITH_INVOICES } from './helpers/rule-catalog'

const context = (...actions: string[]): RuleContext => ({ catalog: CATALOG, actions })
const labels = (ctx: RuleContext, path: string) => choicesFor(ctx, attributeAt(ctx, path)).map(choice => choice.label)

describe('conditions come back unchanged', () => {
  it.each(SEED_RULES)('$words', ({ actions, condition, words }) => {
    const ctx = context(...actions)
    const model = parseCondition(ctx, condition)
    expect(model).not.toBeNull()
    expect(buildCondition(ctx, model!)).toEqual(condition)
    expect(ruleProblem(ctx, model!)).toBeNull()
    expect(describeCondition(ctx, model!)).toBe(words)
  })

  it.each([
    ['one row in brackets', { all: [{ attr: 'subject.mfa', op: 'eq', value: true }] }],
    ['a negated row in a group', { all: [{ not: { attr: 'subject.mfa', op: 'eq', value: true } }, { attr: 'subject.level', op: 'gte', value: 200 }] }],
    ['a double negation', { not: { not: { attr: 'subject.mfa', op: 'eq', value: true } } }],
    ['a time window', { all: [{ attr: 'env.localHour', op: 'gte', value: 9 }, { attr: 'env.localHour', op: 'lt', value: 18 }] }],
    ['a window over midnight', { any: [{ attr: 'env.localHour', op: 'gte', value: 22 }, { attr: 'env.localHour', op: 'lt', value: 6 }] }],
    ['limits on a number', { all: [{ attr: 'subject.level', op: 'gte', value: 100 }, { attr: 'subject.level', op: 'lt', value: 300 }] }],
    ['several roles', { not: { any: [{ attr: 'subject.roles', op: 'contains', value: 'admin' }, { attr: 'subject.roles', op: 'contains', value: 'manager' }] } }],
    ['one role', { attr: 'subject.roles', op: 'contains', value: 'admin' }],
    ['an empty detail', { not: { attr: 'resource.department', op: 'exists' } }],
    ['a list of values', { attr: 'resource.status', op: 'nin', value: ['suspended', 'pending'] }]
  ])('%s', (_name, condition) => {
    const ctx = context('users:read')
    const model = parseCondition(ctx, condition)
    expect(model).not.toBeNull()
    expect(buildCondition(ctx, model!)).toEqual(condition)
  })

  it.each([
    ['deeper nesting', { all: [{ any: [{ attr: 'subject.mfa', op: 'eq', value: true }, { attr: 'env.localHour', op: 'lt', value: 8 }] }, { attr: 'subject.level', op: 'gt', value: 1 }] }],
    ['an unknown detail', { attr: 'subject.shoeSize', op: 'eq', value: 43 }],
    ['a value of another type', { attr: 'subject.level', op: 'eq', value: 'high' }],
    ['an address that is not written as a range', { attr: 'env.ip', op: 'cidr', value: ['10.0.0.5'] }],
    ['a value that would be cleaned up', { attr: 'subject.department', op: 'eq', value: ' Sales' }],
    ['an extra key', { attr: 'subject.mfa', op: 'eq', value: true, note: 'x' }],
    ['an empty group', { all: [] }],
    ['something else', ['x']]
  ])('leaves %s to the text version', (_name, condition) => {
    expect(parseCondition(context('users:read'), condition)).toBeNull()
  })
})

describe('what is offered', () => {
  it('follows the chosen actions', () => {
    const names = (ctx: RuleContext) => attributesFor(ctx).resource.map(attribute => attribute.label)
    expect(names(context())).toEqual([])
    expect(names(context('users:read'))).toEqual(['Account', 'Email', 'Department', 'Account status', 'Created by'])
    expect(names(context('users:read', 'roles:read'))).toEqual(['Account'])
    expect(names(context('roles:*', 'policies:update'))).toEqual(['Is built in'])
    expect(names(context('*'))).toEqual([])
  })

  it('leaves out the UTC clock, but explains a rule that uses it', () => {
    expect(attributesFor(context()).env.map(attribute => attribute.name)).toEqual(['ip', 'localDay', 'localHour'])
    expect(rowProblem(context(), newRuleRow({ attr: 'env.hour', choice: 'lt', value: 8 }))).toBeNull()
  })

  it('explains a detail the actions do not have', () => {
    const row = newRuleRow({ attr: 'resource.department', choice: 'eq', value: 'sales' })
    expect(rowProblem(context(), row)).toContain('Choose the actions first')
    expect(rowProblem(context('users:read', 'roles:read'), row)).toContain('does not exist on everything')
    expect(rowProblem(context('users:read'), row)).toBeNull()
  })

  it('words the comparisons by type', () => {
    const ctx = context('users:read')
    expect(labels(ctx, 'env.localDay')).toEqual(['is one of', 'is not one of'])
    expect(labels(ctx, 'env.localHour')).toEqual(['is between', 'is not between', 'is this time or later', 'is before'])
    expect(labels(ctx, 'env.ip')).toEqual(['is in the range', 'is not in the range'])
    expect(labels(ctx, 'subject.roles')).toEqual(['include at least one of', 'include none of'])
    expect(labels(ctx, 'resource.createdById')[0]).toBe('is the same as the person’s own…')
    expect(labels(ctx, 'resource.department')).toContain('is the same as the person’s own…')
    expect(labels(ctx, 'subject.department')).not.toContain('is the same as the person’s own…')
    expect(labels(context('roles:read'), 'resource.name')).toContain('is one of the person’s own…')
    expect(labels(context('roles:read'), 'resource.level')).toContain('is lower than the person’s own…')
  })

  it('says whose detail a chosen one is', () => {
    const title = (path: string) => detailTitle(attributeAt(context('users:read'), path)!)
    expect(title('resource.department')).toBe('The record’s department')
    expect(title('subject.department')).toBe('The person’s department')
    expect(title('subject.mfa')).toBe('The person has used two-step verification')
    expect(title('env.localHour')).toBe('Time of day')
  })

  it('picks an input by type', () => {
    const ctx = context('users:read')
    const kind = (path: string, choice: string) => valueKind(attributeAt(ctx, path), choice)
    expect(kind('env.localHour', 'between')).toBe('hours')
    expect(kind('env.localDay', 'in')).toBe('weekdays')
    expect(kind('subject.mfa', 'eq')).toBe('boolean')
    expect(kind('subject.roles', 'anyOf')).toBe('options')
    expect(kind('resource.status', 'eq')).toBe('option')
    expect(kind('resource.department', 'eq')).toBe('text')
    expect(kind('resource.department', 'eq:ref')).toBe('ref')
    expect(kind('resource.department', 'not:exists')).toBe('none')
    expect(kind('env.ip', 'not:cidr')).toBe('ranges')
  })
})

describe('changing a row', () => {
  const ctx = context('users:read')

  it('starts with the first comparison and a sensible value', () => {
    expect(withAttribute(ctx, newRuleRow(), 'env.localHour')).toMatchObject({ choice: 'between', value: [9, 18] })
    expect(withAttribute(ctx, newRuleRow(), 'subject.mfa')).toMatchObject({ choice: 'eq', value: true })
    expect(withAttribute(ctx, newRuleRow(), 'resource.createdById')).toMatchObject({ choice: 'eq:ref', value: 'subject.id' })
    expect(withAttribute(ctx, newRuleRow(), 'resource.department')).toMatchObject({ choice: 'eq', value: undefined })
  })

  it('keeps the value when it still fits', () => {
    const row = newRuleRow({ attr: 'resource.status', choice: 'eq', value: 'active' })
    const many = withChoice(ctx, row, 'in')
    expect(many.value).toEqual(['active'])
    expect(withChoice(ctx, many, 'ne').value).toBe('active')
    expect(withChoice(ctx, newRuleRow({ attr: 'resource.department', choice: 'eq', value: 'sales' }), 'eq:ref').value).toBe('subject.department')
    expect(withChoice(ctx, newRuleRow({ attr: 'resource.department', choice: 'eq:ref', value: 'subject.department' }), 'eq').value).toBeUndefined()
  })

  it('cleans values the way the API stores them', () => {
    const build = (attr: string, choice: string, value: RuleModel['rows'][number]['value']) =>
      buildCondition(ctx, { unless: false, match: 'all', grouped: false, rows: [newRuleRow({ attr, choice, value })] })
    expect(build('resource.department', 'eq', '  Sales ')).toEqual({ attr: 'resource.department', op: 'eq', value: 'sales' })
    expect(build('resource.department', 'in', ['Sales', 'sales', 'HR'])).toEqual({ attr: 'resource.department', op: 'in', value: ['sales', 'hr'] })
    expect(build('env.ip', 'cidr', ['203.0.113.7', '2001:DB8::1'])).toEqual({ attr: 'env.ip', op: 'cidr', value: ['203.0.113.7/32', '2001:db8::1/128'] })
  })

  it('says what is missing', () => {
    const problem = (attr: string, choice: string, value?: RuleModel['rows'][number]['value']) => rowProblem(ctx, newRuleRow({ attr, choice, value }))
    expect(rowProblem(ctx, newRuleRow())).toBe('Choose what to check.')
    expect(problem('env.localDay', 'in', [])).toBe('Choose at least one day.')
    expect(problem('env.localHour', 'between', [9, 9])).toBe('Choose two different times.')
    expect(problem('env.ip', 'cidr', ['office'])).toContain('“office” is not a network address')
    expect(problem('resource.department', 'eq', '   ')).toBe('Enter a value.')
    expect(problem('subject.level', 'gte')).toBe('Enter a number.')
    expect(problem('subject.gone', 'eq', 'x')).toContain('no longer exists')
  })

  it('checks network addresses', () => {
    expect(['10.0.0.0/8', '10.0.0.5', 'fc00::/7', '::1'].map(addressRange)).toEqual(['10.0.0.0/8', '10.0.0.5/32', 'fc00::/7', '::1/128'])
    expect(['10.0.0.0/33', '256.1.1.1', '10.0.0', 'abc', '10.0.0.0/8/8', ''].map(addressRange)).toEqual([null, null, null, null, null, null])
  })
})

describe('in plain words', () => {
  it('names days', () => {
    expect(daysText([1, 2, 3, 4, 5])).toBe('Monday to Friday')
    expect(daysText([0, 6])).toBe('Saturday or Sunday')
    expect(daysText([1, 3, 5])).toBe('Monday, Wednesday or Friday')
    expect(daysText([0, 1, 2, 3, 4, 5, 6])).toBe('Monday to Sunday')
  })

  it('tells what a whole rule does', () => {
    const ctx = context('users:delete')
    const point = startingPoints(ctx).find(item => item.id === 'office-hours')!
    const rule = { effect: 'deny' as const, actions: ['users:delete'], permissions: PERMISSIONS, context: ctx }
    expect(describePolicy({ ...rule, condition: parseCondition(ctx, point.condition) })).toBe(
      'Blocks “Delete users” for everyone, including super admins, unless it is Monday to Friday and the time is between 09:00 and 18:00 (Asia/Manila time).'
    )
    expect(describePolicy({ ...rule, condition: parseCondition(ctx, null) })).toBe('Blocks “Delete users” for everyone, including super admins.')
    expect(describePolicy({ ...rule, condition: null })).toContain('when the condition above is true')
    expect(describePolicy({ ...rule, actions: [], condition: null })).toBe('')
    expect(describePolicy({ ...rule, effect: 'allow', actions: ['users:update'], fields: ['firstName', 'lastName'], condition: parseCondition(ctx, null) })).toBe(
      'Allows “Update user profile fields” (only the first name and last name) for everyone who is signed in, whatever their role.'
    )
  })

  it('makes a name the API accepts', () => {
    expect(policyName('Only during office hours')).toBe('only-during-office-hours')
    expect(policyName('  24/7 People’s rule! ')).toBe('peoples-rule')
    expect(policyName('Niño_rule')).toBe('nino_rule')
  })
})

describe('actions', () => {
  it('lists them by what they work on, words first', () => {
    const groups = actionGroups(PERMISSIONS, { catalog: CATALOG })
    expect(groups.map(group => group[0]!.label)).toEqual(['Everything', 'People', 'Roles', 'Access policies', 'System tools'])
    expect(groups[0]![1]).toMatchObject({ label: 'Everything, except the system tools', value: '*' })
    expect(groups[1]![1]).toMatchObject({ label: 'Everything about people', value: 'users:*' })
    expect(groups[1]!.at(-1)).toMatchObject({ label: 'Delete users', description: 'users:delete' })
    expect(groups.flat().map(item => item.value)).not.toContain('*:*')
  })

  it('hides what cannot be used, but keeps what is already chosen', () => {
    const codes = (keep: string[] = []) => actionGroups(PERMISSIONS, { hide: coversPolicies, keep }).flat().flatMap(item => item.value ?? [])
    expect(codes()).not.toContain('*')
    expect(codes()).not.toContain('policies:update')
    expect(codes(['policies:update'])).toContain('policies:update')
    expect(actionGroups(PERMISSIONS, { wildcards: false }).flat().some(item => item.value?.endsWith('*'))).toBe(false)
  })

  it('knows which fields an action can be limited to', () => {
    expect(limitableFields(CATALOG, ['users:update'])).toEqual(['firstName', 'lastName', 'department', 'email'])
    expect(limitableFields(CATALOG, ['users:*'])).toHaveLength(4)
    expect(limitableFields(CATALOG, ['users:read', 'system:*'])).toEqual([])
    expect(limitableFields(null, ['users:update'])).toEqual([])
  })
})

describe('what a developer adds in the API shows up by itself', () => {
  const { catalog, permissions } = WITH_INVOICES
  const ctx: RuleContext = { catalog, actions: ['sales-invoices:update'] }

  it('lists the new permission under a readable group', () => {
    const group = actionGroups(permissions, { catalog }).find(items => items[0]!.label === 'Sales invoices')!
    expect(group.map(item => item.label)).toEqual(['Sales invoices', 'Everything about sales invoices', 'Change an invoice'])
    expect(actionLabel('sales-invoices:update', permissions, catalog)).toBe('Change an invoice')
    expect(limitableFields(catalog, ['sales-invoices:update']).map(humanise)).toEqual(['Due date'])
  })

  it('gives each new detail a name, comparisons and an input', () => {
    const details = attributesFor(ctx).resource
    expect(details.map(item => item.label)).toEqual(['Total amount', 'Payment state', 'Is overdue', 'Owner ID'])
    expect(details.map(item => valueKind(item, choicesFor(ctx, item)[0]!.value))).toEqual(['number', 'option', 'boolean', 'ref'])
  })

  it('builds and describes a rule on it', () => {
    const condition = { all: [{ attr: 'resource.totalAmount', op: 'gt', value: 5000 }, { not: { attr: 'resource.ownerId', op: 'eq', value: { ref: 'subject.id' } } }] }
    const model = parseCondition(ctx, condition)!
    expect(buildCondition(ctx, model)).toEqual(condition)
    expect(describeCondition(ctx, model)).toBe('when the record’s total amount is more than 5000 and the record’s owner ID is not the same as the person’s own account')
  })
})

describe('starting points', () => {
  it('are offered only when their details exist for the actions', () => {
    const ids = (ctx: RuleContext) => startingPoints(ctx).map(point => point.id)
    expect(ids(context('users:delete'))).toEqual(['office-hours', 'office-network', 'two-step', 'own-department'])
    expect(ids(context('roles:read'))).toEqual(['office-hours', 'office-network', 'two-step'])
    const older = { ...CATALOG, environment: CATALOG.environment.filter(item => item.advanced) }
    expect(ids({ catalog: older, actions: ['users:delete'] })).toEqual(['two-step', 'own-department'])
  })
})
