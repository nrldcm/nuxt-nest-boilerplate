import type { AttributeCatalog, AttributeDefinition, Permission } from '#shared/types/api'
import { patternMatches } from './permissions'

/**
 * The model behind the rule builder. It knows the shapes a condition can have, but no action, resource or detail by
 * name: all of those come from the API (`permissions.ts` and `attributes.ts` there), so what a developer adds shows up
 * by itself. Only the starting points at the end name details, and each is offered only when its details exist.
 * A condition is shown in the builder only when it would come back exactly the same; the rest stay text.
 */

export type RuleScope = 'subject' | 'resource' | 'env'
type Scalar = string | number | boolean
export type RuleValue = Scalar | Scalar[] | undefined

export interface RuleAttribute extends AttributeDefinition {
  path: string
  scope: RuleScope
  label: string
  /** Shown under the name only when the API gives no name of its own: descriptions are written for developers. */
  hint?: string
  /** False when the chosen actions have no such detail. */
  available: boolean
}

export interface RuleRow {
  key: string
  attr: string
  /** One of the comparisons of `choicesFor`, for example `between`, `not:cidr` or `eq:ref`. */
  choice: string
  value: RuleValue
}

export interface RuleModel {
  unless: boolean
  match: 'all' | 'any'
  /** A group with a single row keeps its brackets, so that opening and saving a rule changes nothing. */
  grouped: boolean
  rows: RuleRow[]
}

export interface RuleChoice { value: string, label: string }

export interface RuleContext {
  catalog: AttributeCatalog
  actions: readonly string[]
}

type Json = Record<string, unknown>

export const WEEKDAYS: readonly string[] = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** Monday first, the way people plan a week. */
export const WEEK_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0]

let counter = 0

export function newRuleRow(partial: Partial<RuleRow> = {}): RuleRow {
  counter += 1
  return { key: `rule-${counter}`, attr: '', choice: '', value: undefined, ...partial }
}

export function emptyRule(): RuleModel {
  return { unless: false, match: 'all', grouped: false, rows: [] }
}

/** "lastLoginAt" → "Last login at", "audit-logs" → "Audit logs". */
export function humanise(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').trim().toLowerCase().replace(/\bid\b/g, 'ID')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function lowerFirst(text: string): string {
  return /^[A-Z][A-Z]/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1)
}

export function resourceLabel(catalog: AttributeCatalog | null | undefined, resource: string): string {
  return catalog?.resourceLabels?.[resource] ?? humanise(resource)
}

function joinWords(items: readonly string[], word: string): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`
}

// --- Details (attributes) -------------------------------------------------------------------------------------------

/** The resources a set of actions touches. `*` touches all of them. */
export function resourcesOf(catalog: AttributeCatalog, actions: readonly string[]): string[] {
  const known = Object.keys(catalog.resources)
  if (actions.includes('*')) return known
  return [...new Set(actions.map(action => action.split(':')[0]!))].filter(resource => known.includes(resource))
}

function toAttribute(scope: RuleScope, definition: AttributeDefinition, available = true): RuleAttribute {
  return { ...definition, scope, path: `${scope}.${definition.name}`, label: definition.label ?? humanise(definition.name), hint: definition.label ? undefined : definition.description, available }
}

/**
 * Finds `subject.x`, `env.x` or `resource.x`, the same way the API does: a detail of the record must exist, with the same
 * type, on every resource the actions touch. One that exists elsewhere is returned as not available, to explain it.
 */
export function attributeAt({ catalog, actions }: RuleContext, path: string): RuleAttribute | undefined {
  const dot = path.indexOf('.')
  const scope = path.slice(0, dot)
  const name = path.slice(dot + 1)
  const find = (list: AttributeDefinition[] | undefined) => list?.find(item => item.name === name)
  if (scope === 'subject' || scope === 'env') {
    const definition = find(scope === 'subject' ? catalog.subject : catalog.environment)
    return definition && toAttribute(scope, definition)
  }
  if (scope !== 'resource') return undefined
  const definitions = resourcesOf(catalog, actions).map(resource => find(catalog.resources[resource]))
  const first = definitions[0]
  if (first && definitions.every(definition => definition?.type === first.type)) return toAttribute('resource', first)
  const elsewhere = Object.values(catalog.resources).map(find).find(Boolean)
  return elsewhere && toAttribute('resource', elsewhere, false)
}

/** What can be checked for these actions. Details marked `advanced` by the API are left to people who write the text. */
export function attributesFor(context: RuleContext): Record<RuleScope, RuleAttribute[]> {
  const { catalog, actions } = context
  const offered = (list: RuleAttribute[]) => list.filter(attribute => attribute.available && !attribute.advanced)
  const first = resourcesOf(catalog, actions)[0]
  return {
    subject: offered(catalog.subject.map(item => toAttribute('subject', item))),
    resource: offered((first ? catalog.resources[first]! : []).map(item => attributeAt(context, `resource.${item.name}`)!)),
    env: offered(catalog.environment.map(item => toAttribute('env', item)))
  }
}

// --- Comparisons ----------------------------------------------------------------------------------------------------

function readChoice(choice: string): { not: boolean, op: string, ref: boolean } {
  const not = choice.startsWith('not:')
  const rest = not ? choice.slice(4) : choice
  return { not, op: rest.replace(/:ref$/, ''), ref: rest.endsWith(':ref') }
}

const WORDS: Record<string, string> = {
  'eq': 'is', 'ne': 'is not', 'in': 'is one of', 'nin': 'is not one of',
  'gt': 'is more than', 'gte': 'is at least', 'lt': 'is less than', 'lte': 'is at most',
  'exists': 'is filled in', 'not:exists': 'is empty',
  'cidr': 'is in the range', 'not:cidr': 'is not in the range',
  'contains': 'includes', 'not:contains': 'does not include',
  'anyOf': 'include at least one of', 'not:anyOf': 'include none of',
  'between': 'is between', 'not:between': 'is not between',
  'eq:ref': 'is the same as', 'ne:ref': 'is not the same as',
  'in:ref': 'is one of', 'nin:ref': 'is not one of',
  'gt:ref': 'is higher than', 'gte:ref': 'is the same as or higher than', 'lt:ref': 'is lower than', 'lte:ref': 'is the same as or lower than'
}
const HOUR_WORDS: Record<string, string> = {
  gte: 'is this time or later', lt: 'is before', gt: 'is later than the hour of', lte: 'is before the end of the hour of', eq: 'is within the hour of', ne: 'is not within the hour of'
}
/** "Not equal to" reads better than "not: is". */
const OPPOSITE: Record<string, string> = { eq: 'ne', ne: 'eq', in: 'nin', nin: 'in', gt: 'lte', gte: 'lt', lt: 'gte', lte: 'gt' }

export function choiceLabel(attribute: RuleAttribute | undefined, choice: string): string {
  const { not, op, ref } = readChoice(choice)
  const key = not && OPPOSITE[op] ? OPPOSITE[op] + (ref ? ':ref' : '') : choice
  return (attribute?.input === 'hour' ? HOUR_WORDS[key] : undefined) ?? WORDS[key] ?? choice
}

/** What a detail can be compared with instead of a fixed value: something of the signed-in person, or of the moment. */
export function referencesFor(context: RuleContext, attribute: RuleAttribute, choice: string, current?: RuleValue): RuleAttribute[] {
  const { op } = readChoice(choice)
  const candidates = [
    ...context.catalog.subject.map(item => toAttribute('subject', item)),
    ...context.catalog.environment.map(item => toAttribute('env', item))
  ]
  return candidates.filter((item) => {
    if (item.path === current) return true
    if (attribute.scope !== 'resource' || item.advanced || item.input !== attribute.input) return false
    if (op === 'in' || op === 'nin') return attribute.type === 'string' && item.type === 'string[]'
    return item.type === attribute.type && !!item.enum === !!attribute.enum
  }).sort((a, b) => Number(b.name === attribute.name) - Number(a.name === attribute.name))
}

function valueChoices(attribute: RuleAttribute): string[] {
  if (attribute.input === 'weekday') return ['in', 'nin']
  if (attribute.input === 'hour') return ['between', 'not:between', 'gte', 'lt']
  switch (attribute.type) {
    case 'boolean': return ['eq']
    case 'number': return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte']
    case 'string[]': return ['anyOf', 'not:anyOf']
    case 'ip': return ['cidr', 'not:cidr']
    case 'uuid': return ['eq', 'ne', 'exists', 'not:exists']
    default: return ['eq', 'ne', 'in', 'nin', 'exists', 'not:exists']
  }
}

function referenceChoices(context: RuleContext, attribute: RuleAttribute): string[] {
  const ops = attribute.type === 'number'
    ? ['eq', 'lt', 'lte', 'gt', 'gte']
    : attribute.type === 'string[]' || attribute.type === 'boolean' || attribute.type === 'ip' ? [] : ['eq', 'ne', 'in', 'nin']
  return ops.map(op => `${op}:ref`).filter(choice => referencesFor(context, attribute, choice).length > 0)
}

export function choicesFor(context: RuleContext, attribute: RuleAttribute | undefined, current?: string): RuleChoice[] {
  if (!attribute) return []
  const operators = context.catalog.operators as string[]
  const plain = valueChoices(attribute).filter((choice) => {
    const { op } = readChoice(choice)
    return (op === 'between' ? ['gte', 'lt'] : op === 'anyOf' ? ['contains'] : [op]).every(name => operators.includes(name))
  })
  const references = referenceChoices(context, attribute)
  // An account is compared with the person far more often than with a typed ID.
  const values = attribute.type === 'uuid' ? [...references, ...plain] : [...plain, ...references]
  if (current && !values.includes(current)) values.push(current)
  return values.map(value => ({ value, label: choiceLabel(attribute, value) + (value.endsWith(':ref') ? ' the person’s own…' : '') }))
}

// --- Values ---------------------------------------------------------------------------------------------------------

export type ValueKind = 'none' | 'ref' | 'boolean' | 'hour' | 'hours' | 'weekday' | 'weekdays' | 'number' | 'numbers' | 'option' | 'options' | 'text' | 'texts' | 'ranges'

/** Which input asks for the value. */
export function valueKind(attribute: RuleAttribute | undefined, choice: string): ValueKind {
  if (!attribute || !choice) return 'none'
  const { op, ref } = readChoice(choice)
  if (op === 'exists') return 'none'
  if (ref) return 'ref'
  if (op === 'between') return 'hours'
  if (op === 'cidr') return 'ranges'
  const many = op === 'in' || op === 'nin' || op === 'anyOf'
  if (attribute.type === 'boolean') return 'boolean'
  if (attribute.input === 'hour' && !many) return 'hour'
  if (attribute.input === 'weekday') return many ? 'weekdays' : 'weekday'
  if (attribute.type === 'number') return many ? 'numbers' : 'number'
  if (attribute.enum || attribute.input === 'role') return many ? 'options' : 'option'
  return many ? 'texts' : 'text'
}

const LISTS: readonly ValueKind[] = ['weekdays', 'numbers', 'options', 'texts', 'ranges']

function emptyValue(context: RuleContext, attribute: RuleAttribute | undefined, choice: string): RuleValue {
  const kind = valueKind(attribute, choice)
  if (kind === 'boolean') return true
  if (kind === 'hours') return [9, 18]
  if (kind === 'ref') return referencesFor(context, attribute!, choice)[0]?.path
  return LISTS.includes(kind) ? [] : undefined
}

/** A row after another detail is chosen: the first comparison that fits, and an empty value. */
export function withAttribute(context: RuleContext, row: RuleRow, path: string): RuleRow {
  const attribute = attributeAt(context, path)
  const choice = choicesFor(context, attribute)[0]?.value ?? ''
  return { ...row, attr: path, choice, value: emptyValue(context, attribute, choice) }
}

/** A row after another comparison is chosen. The value stays when it still makes sense. */
export function withChoice(context: RuleContext, row: RuleRow, choice: string): RuleRow {
  const attribute = attributeAt(context, row.attr)
  const before = valueKind(attribute, row.choice)
  const after = valueKind(attribute, choice)
  let value = emptyValue(context, attribute, choice)
  if (after === 'ref') {
    if (before === 'ref' && referencesFor(context, attribute!, choice).some(item => item.path === row.value)) value = row.value
  } else if (before === after) value = row.value
  else if (`${before}s` === after && LISTS.includes(after) && row.value !== undefined && !Array.isArray(row.value)) value = [row.value]
  else if (before === `${after}s` && Array.isArray(row.value)) value = row.value[0]
  return { ...row, choice, value }
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

/** "10.0.0.5" → "10.0.0.5/32"; null when it is not an address or a range. The API checks it again. */
export function addressRange(text: string): string | null {
  const [address = '', prefix, ...rest] = text.trim().toLowerCase().split('/')
  const v4 = IPV4.test(address)
  const v6 = !v4 && /^[0-9a-f:.]+$/.test(address) && address.split(':').length >= 3
  if ((!v4 && !v6) || rest.length > 0) return null
  const max = v4 ? 32 : 128
  if (prefix === undefined) return `${address}/${max}`
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= max ? `${address}/${Number(prefix)}` : null
}

function cleanText(attribute: RuleAttribute, value: Scalar): Scalar {
  if (typeof value !== 'string') return value
  // Fixed options keep their own spelling ("GET"); everything else is stored and compared in lower case by the API.
  return attribute.enum ? value : value.trim().toLowerCase()
}

type Finished = { ok: true, value: RuleValue } | { ok: false, problem: string }

/** The value as the API stores it, or the problem in words a person can act on. */
function finishedValue(attribute: RuleAttribute, choice: string, value: RuleValue): Finished {
  const kind = valueKind(attribute, choice)
  const good = (result: RuleValue): Finished => ({ ok: true, value: result })
  const bad = (problem: string): Finished => ({ ok: false, problem })

  if (kind === 'none') return good(undefined)
  if (kind === 'ref') return typeof value === 'string' && value ? good(value) : bad('Choose what to compare it with.')
  if (kind === 'boolean') return typeof value === 'boolean' ? good(value) : bad('Choose yes or no.')
  if (kind === 'hours') {
    if (!Array.isArray(value) || value.length !== 2 || value.some(hour => typeof hour !== 'number')) return bad('Choose both times.')
    return value[0] === value[1] ? bad('Choose two different times.') : good(value)
  }
  if (kind === 'ranges') {
    const list = Array.isArray(value) ? value.map(String) : []
    const wrong = list.find(item => addressRange(item) === null)
    if (wrong !== undefined) return bad(`“${wrong}” is not a network address. Write it like 203.0.113.7 or 10.0.0.0/8.`)
    return list.length ? good([...new Set(list.map(item => addressRange(item)!))]) : bad('Add at least one network address.')
  }
  if (LISTS.includes(kind)) {
    const list = [...new Set((Array.isArray(value) ? value : []).map(item => cleanText(attribute, item)))].filter(item => item !== '')
    if (list.length === 0) return bad(kind === 'weekdays' ? 'Choose at least one day.' : 'Choose or add at least one value.')
    const numeric = kind === 'numbers' || kind === 'weekdays'
    return numeric && list.some(item => typeof item !== 'number') ? bad('Use numbers only.') : good(list)
  }
  if (kind === 'number' || kind === 'hour' || kind === 'weekday') {
    if (typeof value === 'number' && Number.isFinite(value)) return good(value)
    return bad(kind === 'hour' ? 'Choose a time.' : kind === 'weekday' ? 'Choose a day.' : 'Enter a number.')
  }
  const text = value === undefined || Array.isArray(value) ? '' : cleanText(attribute, value)
  return text === '' ? bad(kind === 'option' ? 'Choose a value.' : 'Enter a value.') : good(text)
}

export function rowProblem(context: RuleContext, row: RuleRow): string | null {
  if (!row.attr) return 'Choose what to check.'
  const attribute = attributeAt(context, row.attr)
  if (!attribute) return 'This detail no longer exists. Choose another one.'
  if (!attribute.available) {
    return context.actions.length
      ? `“${attribute.label}” does not exist on everything the chosen actions work on. Choose something else, or make one rule for each kind of record.`
      : `Choose the actions first: “${attribute.label}” depends on them.`
  }
  if (!row.choice) return 'Choose how to compare it.'
  const result = finishedValue(attribute, row.choice, row.value)
  return result.ok ? null : result.problem
}

export function ruleProblem(context: RuleContext, model: RuleModel): string | null {
  return model.rows.map(row => rowProblem(context, row)).find(problem => problem !== null) ?? null
}

// --- Condition ⇄ model ----------------------------------------------------------------------------------------------

function buildRow(context: RuleContext, row: RuleRow): Json {
  const attr = row.attr
  const { not, op, ref } = readChoice(row.choice)
  const result = finishedValue(attributeAt(context, attr)!, row.choice, row.value)
  const value = result.ok ? result.value : row.value
  let condition: Json
  if (op === 'exists') condition = { attr, op }
  else if (op === 'between') {
    const [from, to] = value as [number, number]
    // From 22:00 to 06:00 goes over midnight: late in the evening, or early in the morning.
    condition = { [from < to ? 'all' : 'any']: [{ attr, op: 'gte', value: from }, { attr, op: 'lt', value: to }] }
  } else if (op === 'anyOf') {
    const items = (value as Scalar[]).map(item => ({ attr, op: 'contains', value: item }))
    condition = items.length === 1 ? items[0]! : { any: items }
  } else condition = { attr, op, value: ref ? { ref: value } : value }
  return not ? { not: condition } : condition
}

/** Call it only without a `ruleProblem`. Null means: no condition. */
export function buildCondition(context: RuleContext, model: RuleModel): Json | null {
  if (model.rows.length === 0) return null
  const rows = model.rows.map(row => buildRow(context, row))
  const condition = rows.length === 1 && !model.grouped ? rows[0]! : { [model.match]: rows }
  return model.unless ? { not: condition } : condition
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Two comparisons that people read as one: "is between", "include at least one of". */
function parsePair(context: RuleContext, node: Json): Omit<RuleRow, 'key'> | null {
  const kind = Array.isArray(node.all) ? 'all' : Array.isArray(node.any) ? 'any' : null
  if (!kind) return null
  const items = node[kind] as unknown[]
  if (items.length < 2 || !items.every(isObject)) return null
  const list = items as Json[]
  const attr = list[0]!.attr
  if (typeof attr !== 'string' || list.some(item => item.attr !== attr)) return null
  if (kind === 'any' && list.every(item => item.op === 'contains' && typeof item.value === 'string')) {
    return { attr, choice: 'anyOf', value: list.map(item => item.value as string) }
  }
  const [from, to] = list as [Json, Json]
  if (list.length !== 2 || from.op !== 'gte' || to.op !== 'lt' || attributeAt(context, attr)?.input !== 'hour') return null
  if (typeof from.value !== 'number' || typeof to.value !== 'number' || (kind === 'all') !== (from.value < to.value)) return null
  return { attr, choice: 'between', value: [from.value, to.value] }
}

function parseRow(context: RuleContext, node: unknown): RuleRow | null {
  if (!isObject(node)) return null
  const not = 'not' in node
  const inner = not ? node.not : node
  if (!isObject(inner)) return null
  const prefix = not ? 'not:' : ''
  const pair = parsePair(context, inner)
  if (pair) return newRuleRow({ ...pair, choice: prefix + pair.choice })
  if (typeof inner.attr !== 'string' || typeof inner.op !== 'string') return null
  if (isObject(inner.value)) return newRuleRow({ attr: inner.attr, choice: `${prefix}${inner.op}:ref`, value: inner.value.ref as string })
  if (inner.op === 'contains') return newRuleRow({ attr: inner.attr, choice: `${prefix}anyOf`, value: [inner.value as Scalar] })
  return newRuleRow({ attr: inner.attr, choice: prefix + inner.op, value: inner.value as RuleValue })
}

export function sameCondition(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) return Array.isArray(right) && left.length === right.length && left.every((item, index) => sameCondition(item, right[index]))
  if (!isObject(left)) return left === right
  const keys = Object.keys(left)
  return isObject(right) && keys.length === Object.keys(right).length && keys.every(key => key in right && sameCondition(left[key], right[key]))
}

function isReadable(context: RuleContext, row: RuleRow): boolean {
  const attribute = attributeAt(context, row.attr)
  if (!attribute || !finishedValue(attribute, row.choice, row.value).ok) return false
  const { op, ref } = readChoice(row.choice)
  if (ref || op === 'exists' || op === 'cidr' || op === 'between') return true
  const type = attribute.type === 'number' ? 'number' : attribute.type === 'boolean' ? 'boolean' : 'string'
  return (Array.isArray(row.value) ? row.value : [row.value]).every(item => typeof item === type)
}

/**
 * The model of a condition, or null when the builder cannot show it without changing it: deeper nesting, an unknown
 * detail, a value of another type. A detail that the chosen actions do not have is shown, with an explanation.
 */
export function parseCondition(context: RuleContext, condition: unknown): RuleModel | null {
  if (condition === null || condition === undefined) return emptyRule()
  if (!isObject(condition)) return null
  const unless = 'not' in condition
  const body = unless ? condition.not : condition
  if (!isObject(body)) return null

  const single = parseRow(context, body)
  const match = !single && Array.isArray(body.any) ? 'any' : 'all'
  const rows = single ? [single] : Array.isArray(body[match]) ? (body[match] as unknown[]).map(item => parseRow(context, item)) : []
  if (rows.length === 0 || rows.some(row => row === null || !isReadable(context, row))) return null
  const model: RuleModel = { unless, match, grouped: !single && rows.length === 1, rows: rows as RuleRow[] }
  return sameCondition(buildCondition(context, model), condition) ? model : null
}

// --- Words ----------------------------------------------------------------------------------------------------------

export const formatHour = (hour: number) => `${String(hour).padStart(2, '0')}:00`

/** [1, 2, 3, 4, 5] → "Monday to Friday". */
export function daysText(days: readonly number[]): string {
  const positions = WEEK_ORDER.flatMap((day, index) => days.includes(day) ? [index] : [])
  const name = (position: number) => WEEKDAYS[WEEK_ORDER[position]!]!
  const groups: string[] = []
  for (let start = 0; start < positions.length;) {
    let end = start
    while (positions[end + 1] === positions[end]! + 1) end += 1
    if (end - start >= 2) groups.push(`${name(positions[start]!)} to ${name(positions[end]!)}`)
    else groups.push(...positions.slice(start, end + 1).map(name))
    start = end + 1
  }
  return joinWords(groups, 'or')
}

const OWNER: Record<RuleScope, string> = { subject: 'the person’s ', resource: 'the record’s ', env: 'the ' }
/** A yes-or-no detail that already reads as a sentence, such as "Has used two-step verification". */
const VERB = /^(?:Has|Is|Can|Was|May|Does)\b/

/** A chosen detail with its owner: "Department" alone could be the person's or the record's. */
export function detailTitle(attribute: RuleAttribute): string {
  if (attribute.scope === 'env') return attribute.label
  const owner = attribute.type === 'boolean' && VERB.test(attribute.label) ? OWNER[attribute.scope].replace('’s', '') : OWNER[attribute.scope]
  return (owner + lowerFirst(attribute.label)).replace(/^the/, 'The')
}

export function describeRow(context: RuleContext, row: RuleRow): string {
  const attribute = attributeAt(context, row.attr)
  if (!attribute) return '…'
  const { not, op, ref } = readChoice(row.choice)
  const label = OWNER[attribute.scope] + lowerFirst(attribute.label)
  const { value } = row

  if (ref) {
    const other = attributeAt(context, String(value))
    const words = other ? `${other.scope === 'subject' ? 'the person’s own' : 'the'} ${lowerFirst(other.label)}` : 'something that no longer exists'
    return `${label} ${choiceLabel(attribute, row.choice)} ${words}`
  }
  if (attribute.type === 'boolean') {
    const yes = (value === true) === ((op === 'eq') !== not)
    const verb = VERB.exec(attribute.label)?.[0]
    if (!verb) return `${label} is ${yes ? 'yes' : 'no'}`
    const who = attribute.scope === 'subject' ? 'the person' : attribute.scope === 'resource' ? 'the record' : 'it'
    return `${who} ${lowerFirst(verb)}${yes ? '' : ' not'}${attribute.label.slice(verb.length)}`
  }
  if (attribute.input === 'weekday' && ['eq', 'ne', 'in', 'nin'].includes(op)) {
    const positive = (op === 'in' || op === 'eq') !== not
    return `${attribute.advanced ? label : 'it'} is ${positive ? '' : 'not '}${daysText([value].flat() as number[])}`
  }
  if (attribute.input === 'hour' && ['between', 'gte', 'gt', 'lt', 'lte'].includes(op)) {
    const is = `${attribute.advanced ? label : 'the time'} is${not ? ' not' : ''}`
    if (op === 'between') return `${is} between ${(value as number[]).map(formatHour).join(' and ')}`
    const hour = value as number
    return op === 'gte' || op === 'gt' ? `${is} ${formatHour(op === 'gt' ? hour + 1 : hour)} or later` : `${is} before ${formatHour(op === 'lte' ? hour + 1 : hour)}`
  }
  const words = `${label} ${choiceLabel(attribute, row.choice)}`
  return op === 'exists' ? words : `${words} ${joinWords([value].flat().map(item => typeof item === 'number' ? String(item) : `“${item}”`), 'or')}`
}

export function usesLocalClock(attribute: RuleAttribute | undefined): boolean {
  return attribute?.scope === 'env' && !attribute.advanced && (attribute.input === 'hour' || attribute.input === 'weekday')
}

/** "unless it is Monday to Friday and the time is between 09:00 and 18:00 (Asia/Manila time)", or "" without a condition. */
export function describeCondition(context: RuleContext, model: RuleModel): string {
  if (model.rows.length === 0) return ''
  // The time zone is said once, at the last day or time.
  const zoneAt = model.rows.findLastIndex(row => usesLocalClock(attributeAt(context, row.attr)))
  const rows = model.rows.map((row, index) => describeRow(context, row) + (index === zoneAt ? ` (${context.catalog.timeZone} time)` : ''))
  return `${model.unless ? 'unless' : 'when'} ${joinWords(rows, model.match === 'all' ? 'and' : 'or')}`
}

// --- Actions --------------------------------------------------------------------------------------------------------

export function actionLabel(code: string, permissions: readonly Permission[], catalog?: AttributeCatalog | null): string {
  if (code === '*') return 'Everything, except the system tools'
  if (code.endsWith(':*')) return `Everything about ${lowerFirst(resourceLabel(catalog, code.slice(0, -2)))}`
  return permissions.find(permission => permission.code === code)?.description ?? code
}

export interface ActionItem { label: string, value?: string, description?: string, group?: string, type?: 'label' }

/**
 * Actions for a picker, grouped by what they work on, with the words first and the code under them. The list is the one
 * of the API: a permission a developer adds is here without a change in the web app.
 */
export function actionGroups(
  permissions: readonly Permission[],
  options: { catalog?: AttributeCatalog | null, wildcards?: boolean, hide?: (code: string) => boolean, keep?: readonly string[] } = {}
): ActionItem[][] {
  const { catalog, wildcards = true, hide, keep = [] } = options
  const groups = new Map<string, ActionItem[]>()
  for (const { code } of permissions) {
    if (!keep.includes(code) && ((!wildcards && code.endsWith('*')) || hide?.(code))) continue
    const resource = code.split(':')[0]!
    const group = resource === '*' ? 'Everything' : resourceLabel(catalog, resource)
    const items = groups.get(group) ?? [{ label: group, type: 'label' as const }]
    items.push({ label: actionLabel(code, permissions, catalog), value: code, description: code, group })
    groups.set(group, items)
  }
  return [...groups.values()]
}

/** Refused by the API in a "Block" rule, because it could lock out everyone who can repair the rule. */
export const coversPolicies = (code: string) => code === '*' || code.startsWith('policies:')

/** The fields the chosen actions can be limited to; empty when none of them works on single fields. */
export function limitableFields(catalog: AttributeCatalog | null | undefined, actions: readonly string[]): string[] {
  const scoped = Object.entries(catalog?.fieldScopedActions ?? {}).filter(([code]) => actions.some(action => patternMatches(action, code)))
  return [...new Set(scoped.flatMap(([, fields]) => fields))]
}

/** The whole rule in one sentence. `condition` is null when the builder cannot show it. Empty without an action. */
export function describePolicy(rule: {
  effect: 'allow' | 'deny'
  actions: readonly string[]
  fields?: readonly string[]
  permissions: readonly Permission[]
  context: RuleContext
  condition: RuleModel | null
}): string {
  const { effect, actions, fields = [], permissions, context, condition } = rule
  if (actions.length === 0) return ''
  const names = actions.slice(0, 3).map(code => `“${actionLabel(code, permissions, context.catalog)}”`)
  if (actions.length > 3) names.push(`${actions.length - 3} more`)
  const limited = effect === 'allow' && fields.length ? ` (only the ${joinWords(fields.map(field => lowerFirst(humanise(field))), 'and')})` : ''
  const when = condition ? describeCondition(context, condition) : 'when the condition above is true'
  const who = effect === 'deny' ? 'for everyone, including super admins' : 'for everyone who is signed in, whatever their role'
  return `${effect === 'deny' ? 'Blocks' : 'Allows'} ${joinWords(names, 'and')}${limited} ${who}${when ? `, ${when}` : ''}.`
}

/** "Only during office hours" → "only-during-office-hours", the form the API accepts. */
export function policyName(text: string): string {
  return text.normalize('NFKD').toLowerCase().replace(/[̀-ͯ'’]/g, '').replace(/[^a-z0-9_]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 100).replace(/[-_]+$/, '')
}

// --- Starting points ------------------------------------------------------------------------------------------------

export interface StartingPoint { id: string, title: string, text: string, icon: string, condition: Json }

const STARTING_POINTS: readonly StartingPoint[] = [
  {
    id: 'office-hours',
    title: 'Only during office hours',
    text: 'Blocked in the evening and on weekends.',
    icon: 'i-lucide-clock',
    condition: {
      not: {
        all: [
          { attr: 'env.localDay', op: 'in', value: [1, 2, 3, 4, 5] },
          { all: [{ attr: 'env.localHour', op: 'gte', value: 9 }, { attr: 'env.localHour', op: 'lt', value: 18 }] }
        ]
      }
    }
  },
  {
    id: 'office-network',
    title: 'Only from the office network',
    text: 'Blocked from anywhere else. Put in your own addresses.',
    icon: 'i-lucide-building-2',
    condition: { not: { attr: 'env.ip', op: 'cidr', value: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'] } }
  },
  {
    id: 'two-step',
    title: 'Only with two-step verification',
    text: 'Blocked until the person signs in with a second step.',
    icon: 'i-lucide-shield-check',
    condition: { not: { attr: 'subject.mfa', op: 'eq', value: true } }
  },
  {
    id: 'own-department',
    title: 'Only in their own department',
    text: 'Blocked for records of another department.',
    icon: 'i-lucide-users',
    condition: { not: { attr: 'resource.department', op: 'eq', value: { ref: 'subject.department' } } }
  }
]

/** Ready-made "Block" rules whose details all exist for the chosen actions. */
export function startingPoints(context: RuleContext): StartingPoint[] {
  return STARTING_POINTS.filter((point) => {
    const model = parseCondition(context, point.condition)
    return model !== null && ruleProblem(context, model) === null
  })
}
