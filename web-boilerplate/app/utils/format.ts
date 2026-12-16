const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })
const dateOnly = new Intl.DateTimeFormat('en', { dateStyle: 'medium' })
const number = new Intl.NumberFormat('en')

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : dateTime.format(date)
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : dateOnly.format(date)
}

export function formatNumber(value: number): string {
  return number.format(value)
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(value > 0 && value < 0.01 ? 2 : 1)}%`
}

export function fullName(user: { firstName: string, lastName: string }): string {
  return `${user.firstName} ${user.lastName}`.trim()
}

export function initials(user: { firstName: string, lastName: string }): string {
  return `${user.firstName[0] ?? ''}${user.lastName[0] ?? ''}`.toUpperCase()
}

export function toIso(value: string | undefined | null): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2)
}

export function parseJsonObject(text: string): { ok: true, value: unknown } | { ok: false, error: string } {
  if (!text.trim()) return { ok: true, value: null }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    // The parser's own message ("Unexpected token } in JSON at position 5") is not for people.
    return { ok: false, error: 'check the brackets, quotes and commas' }
  }
}

export { isServerRoute, safeRedirect } from '#shared/validation/redirect'
